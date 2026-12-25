import SwiftUI

/// The cube standing still, for places that cannot animate.
struct VegaMark: View {
    var body: some View {
        Canvas { context, size in
            let scale = min(size.width, size.height) / 48
            func path(_ points: [(Double, Double)]) -> Path {
                var path = Path()
                path.addLines(points.map { CGPoint(x: $0.0 * scale, y: $0.1 * scale) })
                path.closeSubpath()
                return path
            }
            let roof = path([(24, 5), (41, 13), (24, 21), (7, 13)])
            let left = path([(7, 13), (24, 21), (24, 43), (7, 34)])
            let right = path([(41, 13), (24, 21), (24, 43), (41, 34)])
            context.fill(roof, with: .color(CallPhase.speaking.tint))
            context.fill(left, with: .color(CallPhase.speaking.tint.opacity(0.28)))
            context.fill(right, with: .color(CallPhase.speaking.tint.opacity(0.14)))
            for face in [roof, left, right] {
                context.stroke(face, with: .color(.primary.opacity(0.9)), style: StrokeStyle(lineWidth: 1.8 * scale, lineJoin: .round))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
