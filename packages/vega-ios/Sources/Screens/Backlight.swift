import SwiftUI

/// A light behind the island in the colour of what Vega does. It only moves when that changes.
struct Backlight: View {
    enum Mood: Equatable {
        case rest
        case call(CallPhase)
    }

    let mood: Mood
    @Environment(\.colorScheme) private var colorScheme

    private var tint: Color {
        switch mood {
        case .rest: .accentColor
        case .call(let phase): phase.tint
        }
    }

    private var strength: Double {
        let strength = switch mood {
        case .rest, .call(.connecting): 0.16
        case .call(.speaking): 0.5
        case .call: 0.36
        }
        return colorScheme == .dark ? strength : strength * 0.6
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(.systemBackground)
            EllipticalGradient(colors: [tint.opacity(strength), tint.opacity(strength * 0.4), .clear], center: .bottom)
                .frame(height: 420)
        }
        .animation(.easeInOut(duration: 0.9), value: mood)
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}
