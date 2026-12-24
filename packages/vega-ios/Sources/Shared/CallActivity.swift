import ActivityKit
import AppIntents
import SwiftUI

/// What Vega is doing in a call, in the words the screen, the lock screen and the Dynamic Island share.
enum CallPhase: String, Codable {
    case connecting, listening, thinking, working, waiting, speaking, napping

    var label: String {
        switch self {
        case .connecting: "Bağlanıyor"
        case .listening: "Dinliyor"
        case .thinking: "Düşünüyor"
        case .working: "Çalışıyor"
        case .waiting: "Seni bekliyor"
        case .speaking: "Anlatıyor"
        case .napping: "Uyuyor"
        }
    }

    var tint: Color {
        switch self {
        case .connecting: .gray
        case .listening: Color(red: 0.36, green: 0.72, blue: 1)
        case .thinking, .working: Color(red: 0.56, green: 0.51, blue: 1)
        case .waiting: .orange
        case .speaking: Color(red: 0.16, green: 0.6, blue: 1)
        case .napping: Color(red: 0.45, green: 0.5, blue: 0.68)
        }
    }

    var symbol: String {
        switch self {
        case .connecting: "antenna.radiowaves.left.and.right"
        case .listening: "waveform"
        case .thinking: "ellipsis"
        case .working: "gearshape.fill"
        case .waiting: "hand.raised.fill"
        case .speaking: "speaker.wave.2.fill"
        case .napping: "moon.zzz.fill"
        }
    }
}

/// The live notification of a call.
struct CallActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var phase: CallPhase
        var isMuted: Bool
        /// Vega speaks and does not hear the user meanwhile.
        var isDeaf = false
        var work: Work?
        /// How much goes on while Vega naps.
        var napDetail: String?
    }

    struct Work: Codable, Hashable {
        let title: String
        let step: String?
        let stepCount: Int
        let startedAt: Date
    }

    let startedAt: Date

    /// Everyone can read the lock screen, so a step that names a file, a site or a command stays in the app.
    static func publicStep(_ text: String) -> String? {
        text.contains(/\S[.\/]\S|[:~\/\\]/) ? nil : text
    }
}

/// The buttons of the live notification. The system runs them inside the app, which fills in what they do.
@MainActor
enum CallButtons {
    static var toggleMicrophone: () -> Void = {}
    static var silence: () -> Void = {}
    static var end: () -> Void = {}
    static var wake: () -> Void = {}
}

struct ToggleMicrophoneIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Mikrofonu aç ya da kapat"
    static let isDiscoverable = false

    func perform() async -> some IntentResult {
        await CallButtons.toggleMicrophone()
        return .result()
    }
}

struct SilenceIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Vega'yı sustur"
    static let isDiscoverable = false

    func perform() async -> some IntentResult {
        await CallButtons.silence()
        return .result()
    }
}

struct WakeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Vega'yı uyandır"
    static let isDiscoverable = false

    func perform() async -> some IntentResult {
        await CallButtons.wake()
        return .result()
    }
}

struct EndCallIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Görüşmeyi bitir"
    static let isDiscoverable = false

    func perform() async -> some IntentResult {
        await CallButtons.end()
        return .result()
    }
}
