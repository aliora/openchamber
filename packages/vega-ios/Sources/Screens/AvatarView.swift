import SwiftUI

// The OpenChamber logo (packages/ui/src/components/ui/openChamberLogoArt.ts) as a real cube turning on its
// vertical axis. Its rest pose is the logo's isometric view; the roof carries the logo's three tiers, which
// light with the voice. Every look of the avatar lives in this file, so a new style replaces only it.

private let isometricPitch = atan(1 / 2.0.squareRoot())
private let restYaw = Double.pi / 4
private let tierScales: [Double] = [0.8, 0.58, 0.36]
private let tierRest: [Double] = [0.12, 0.15, 0.38]
private let tierLit: [Double] = [0.55, 0.48, 0.85]
private let roofOpacity = 0.08

private struct Vector3 {
    var x, y, z: Double
}

/// Turns per second of the cube in each state; thinking speeds up the longer a job runs.
private func turnSpeed(_ state: AvatarState, level: Double, thinkingFor: TimeInterval) -> Double {
    switch state {
    case .asleep, .napping: return 0
    case .listening: return 0.06 + level * 0.25
    case .thinking: return min(0.18 + thinkingFor * 0.02, 0.45)
    case .speaking: return 0.08 + level * 0.2
    }
}

/// How much bigger the cube gets at full voice, and how fast its size follows; the web avatar uses the same values.
private let voiceGrowth = 0.22
private let scaleEasePerSecond = 5.0
/// Waking, falling asleep and every change of light fade over about a quarter second, as on the web.
private let lightEasePerSecond = 8.0
private let asleepDim = 0.55
/// The breath of a nap: seconds from one to the next, how much bigger the cube gets and how much its light rises.
private let breathSeconds = 5.0
private let breathGrowth = 0.08
private let breathLight = 0.45

private func ease(_ from: Double, to: Double, delta: Double, perSecond: Double) -> Double {
    from + (to - from) * min(delta * perSecond, 1)
}

/// Strength of the accent glow behind the cube; the voice makes it swell.
private func glowTarget(_ state: AvatarState, loudness: Double) -> Double {
    switch state {
    case .asleep, .napping: return 0
    case .listening, .speaking: return 0.12 + 0.3 * loudness
    case .thinking: return 0.12
    }
}

/// 0…1 light of one roof tier: the voice lights them bottom up, thinking walks a light around them.
private func tierTarget(_ state: AvatarState, index: Int, now: Date, loudness: Double, thinkingFor: TimeInterval) -> Double {
    switch state {
    case .asleep, .napping:
        return 0
    case .listening, .speaking:
        let threshold = Double(index) * 0.28
        return min(max((loudness - threshold) / 0.3, 0), 1)
    case .thinking:
        let steps = now.timeIntervalSinceReferenceDate * min(1.5 + thinkingFor * 0.1, 4)
        return Int(steps) % tierScales.count == index ? 1 : 0.15
    }
}

/// Keeps the turn, the size and the light going across frames, so no state change makes the cube jump.
private final class AvatarClock {
    var yaw = restYaw
    var lastTick: Date?
    var thinkingSince: Date?
    var smoothedLevel = 0.0
    var scale = 1.0
    /// 0 asleep … 1 awake: dims the cube and turns the tiers from ink to accent.
    var awake = 0.0
    var glow = 0.0
    var tint = EasedColor()
    var tiers = tierScales.map { _ in 0.0 }

    func advance(to now: Date, state: AvatarState, level: Double, tint: Color.Resolved, reduceMotion: Bool) -> Double {
        let delta = min(lastTick.map { now.timeIntervalSince($0) } ?? 0, 0.1)
        lastTick = now
        self.tint.move(to: tint, by: delta * lightEasePerSecond)
        smoothedLevel = ease(smoothedLevel, to: level, delta: delta, perSecond: 12)
        let isAwake = state != .asleep && state != .napping
        let voiced = !reduceMotion && (state == .speaking || state == .listening)
        let breath = state == .napping && !reduceMotion ? (1 - cos(now.timeIntervalSinceReferenceDate / breathSeconds * 2 * .pi)) / 2 : 0
        scale = ease(scale, to: 1 + breathGrowth * breath + (voiced ? voiceGrowth * smoothedLevel : 0), delta: delta, perSecond: scaleEasePerSecond)
        if state == .thinking {
            if thinkingSince == nil { thinkingSince = now }
        } else {
            thinkingSince = nil
        }
        let thinkingFor = thinkingSince.map { now.timeIntervalSince($0) } ?? 0
        awake = ease(awake, to: isAwake ? 1 : breathLight * breath, delta: delta, perSecond: lightEasePerSecond)
        glow = ease(glow, to: glowTarget(state, loudness: smoothedLevel), delta: delta, perSecond: lightEasePerSecond)
        tiers = tiers.indices.map { index in
            let target = tierTarget(state, index: index, now: now, loudness: smoothedLevel, thinkingFor: thinkingFor)
            return ease(tiers[index], to: target, delta: delta, perSecond: lightEasePerSecond)
        }
        if reduceMotion || !isAwake {
            // Settle back to the logo pose instead of snapping.
            let offset = remainder(yaw - restYaw, Double.pi / 2)
            yaw -= offset * min(delta * 3, 1)
            return yaw
        }
        yaw += turnSpeed(state, level: smoothedLevel, thinkingFor: thinkingFor) * 2 * Double.pi * delta
        return yaw
    }
}

struct AvatarView: View {
    let state: AvatarState
    /// Microphone level while listening, Vega's voice level while speaking; 0…1 RMS.
    let level: Float
    var tint = Color.accentColor

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isCovered) private var isCovered
    @State private var clock = AvatarClock()

    var body: some View {
        // A nap may last for hours, and its breath is slow.
        TimelineView(.animation(minimumInterval: state == .napping ? 1 / 12 : 1 / 30, paused: isCovered)) { timeline in
            Canvas { context, size in
                let now = timeline.date
                let loudness = min(Double(level) * 8, 1)
                let yaw = clock.advance(to: now, state: state, level: loudness, tint: tint.resolve(in: context.environment), reduceMotion: reduceMotion)
                draw(in: &context, size: size, yaw: yaw)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Text("Vega"))
        .accessibilityValue(Text(accessibilityState))
    }

    private var accessibilityState: String {
        switch state {
        case .asleep, .napping: return String(localized: "Uyuyor")
        case .listening: return String(localized: "Dinliyor")
        case .thinking: return String(localized: "Düşünüyor")
        case .speaking: return String(localized: "Konuşuyor")
        }
    }

    private func draw(in context: inout GraphicsContext, size: CGSize, yaw: Double) {
        // The rest pose leaves room for full growth, so the loudest cube still fits the frame.
        let scale = min(size.width, size.height) * 0.45 / (1 + voiceGrowth) / 3.0.squareRoot() * clock.scale
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let ink = Color.primary
        let accent = clock.tint.shown
        let dim = asleepDim + (1 - asleepDim) * clock.awake

        let project: (Vector3) -> CGPoint = { point in
            let rotated = rotate(point, yaw: yaw)
            return CGPoint(x: center.x + rotated.x * scale, y: center.y - rotated.y * scale)
        }

        if clock.glow > 0.001 {
            let glow = clock.glow
            let radius = min(size.width, size.height) / 2
            context.fill(
                Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)),
                with: .radialGradient(
                    Gradient(colors: [accent.opacity(glow), accent.opacity(0)]),
                    center: center, startRadius: 0, endRadius: radius
                )
            )
        }

        let light = Vector3(x: -0.5, y: 0.8, z: 0.6)
        let lineWidth = max(1.5, scale * 0.05)
        for face in cubeFaces {
            let normal = rotate(face.normal, yaw: yaw)
            guard normal.z > 0.001 else { continue }
            let path = polygon(face.corners.map(project))
            if face.isRoof {
                context.fill(path, with: .color(ink.opacity(roofOpacity * dim)))
            } else {
                let shade = max(0, dot(normal, light) / 1.2)
                let wall = (colorScheme == .dark ? 0.05 : 0.03) + 0.17 * (1 - shade)
                context.fill(path, with: .color(ink.opacity(wall * dim)))
            }
        }

        for (index, tierScale) in tierScales.enumerated() {
            let corners = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)].map { Vector3(x: $0.0 * tierScale, y: 1, z: $0.1 * tierScale) }
            let opacity = (tierRest[index] + (tierLit[index] - tierRest[index]) * clock.tiers[index]) * dim
            let path = polygon(corners.map(project))
            // Ink fades out as the accent fades in, so waking recolours the tiers gradually.
            context.fill(path, with: .color(ink.opacity(opacity * (1 - clock.awake))))
            context.fill(path, with: .color(accent.opacity(opacity * clock.awake)))
        }

        for face in cubeFaces where rotate(face.normal, yaw: yaw).z > 0.001 {
            context.stroke(polygon(face.corners.map(project)), with: .color(ink.opacity(0.85 * dim)),
                           style: StrokeStyle(lineWidth: lineWidth, lineJoin: .round))
        }
    }
}

private struct CubeFace {
    let corners: [Vector3]
    let normal: Vector3
    var isRoof = false
}

private let cubeFaces: [CubeFace] = [
    CubeFace(corners: [.init(x: -1, y: 1, z: -1), .init(x: 1, y: 1, z: -1), .init(x: 1, y: 1, z: 1), .init(x: -1, y: 1, z: 1)],
             normal: .init(x: 0, y: 1, z: 0), isRoof: true),
    CubeFace(corners: [.init(x: -1, y: -1, z: 1), .init(x: 1, y: -1, z: 1), .init(x: 1, y: 1, z: 1), .init(x: -1, y: 1, z: 1)],
             normal: .init(x: 0, y: 0, z: 1)),
    CubeFace(corners: [.init(x: 1, y: -1, z: -1), .init(x: -1, y: -1, z: -1), .init(x: -1, y: 1, z: -1), .init(x: 1, y: 1, z: -1)],
             normal: .init(x: 0, y: 0, z: -1)),
    CubeFace(corners: [.init(x: 1, y: -1, z: 1), .init(x: 1, y: -1, z: -1), .init(x: 1, y: 1, z: -1), .init(x: 1, y: 1, z: 1)],
             normal: .init(x: 1, y: 0, z: 0)),
    CubeFace(corners: [.init(x: -1, y: -1, z: -1), .init(x: -1, y: -1, z: 1), .init(x: -1, y: 1, z: 1), .init(x: -1, y: 1, z: -1)],
             normal: .init(x: -1, y: 0, z: 0)),
]

/// Yaw around the vertical axis, then the isometric tilt toward the viewer (who looks down −z).
private func rotate(_ point: Vector3, yaw: Double) -> Vector3 {
    let x = point.x * cos(yaw) + point.z * sin(yaw)
    let z = -point.x * sin(yaw) + point.z * cos(yaw)
    let y = point.y * cos(isometricPitch) - z * sin(isometricPitch)
    let depth = point.y * sin(isometricPitch) + z * cos(isometricPitch)
    return Vector3(x: x, y: y, z: depth)
}

private func dot(_ a: Vector3, _ b: Vector3) -> Double {
    a.x * b.x + a.y * b.y + a.z * b.z
}

private func polygon(_ points: [CGPoint]) -> Path {
    var path = Path()
    path.addLines(points)
    path.closeSubpath()
    return path
}
