import ActivityKit
import AppIntents
import SwiftUI

/// What Vega is doing in a call, in the words the screen, the lock screen and the Dynamic Island share.
enum CallPhase: String, Codable {
    case connecting, listening, thinking, working, waiting, speaking

    var label: String {
        switch self {
        case .connecting: "Bağlanıyor"
        case .listening: "Dinliyor"
        case .thinking: "Düşünüyor"
        case .working: "Çalışıyor"
        case .waiting: "Seni bekliyor"
        case .speaking: "Anlatıyor"
        }
    }

    var tint: Color {
        switch self {
        case .connecting: .gray
        case .listening: Color(red: 0.36, green: 0.72, blue: 1)
        case .thinking, .working: Color(red: 0.56, green: 0.51, blue: 1)
        case .waiting: .orange
        case .speaking: Color(red: 0.16, green: 0.6, blue: 1)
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
        }
    }
}

/// The live notification of a call.
struct CallActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var phase: CallPhase
        var isMuted: Bool
        var work: Work?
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
    static var end: () -> Void = {}
}

struct ToggleMicrophoneIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Mikrofonu aç ya da kapat"
    static let isDiscoverable = false

    func perform() async -> some IntentResult {
        await CallButtons.toggleMicrophone()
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
