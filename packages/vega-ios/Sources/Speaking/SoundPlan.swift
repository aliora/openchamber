import Foundation

/// Decides how a call sounds on what it plays through. Only the call setup cancels every echo, and it sounds like a
/// phone call, so it is used only where the microphone would otherwise hear Vega.
struct SoundPlan {
    enum Setup: String {
        /// Sounds like music. Bluetooth plays in A2DP, and the phone's own microphone listens unless the headphones record
        /// in high quality.
        case media
        /// The voice processor; Bluetooth is limited to the hands-free profile.
        case call
    }

    struct Output: Equatable {
        enum Kind { case phone, headphones, bluetoothMusic, bluetoothCall, other }

        let kind: Kind
        let id: String

        init(kind: Kind, id: String) {
            // One Bluetooth device has a port for music and one for calls: "<address>-tacl" and "<address>-tsco".
            (self.kind, self.id) = (kind, id.replacing(/-t(acl|sco)$/, with: ""))
        }

        var isBluetooth: Bool { kind == .bluetoothMusic || kind == .bluetoothCall }
    }

    /// Outputs whose sound the microphone picked up: Bluetooth speakers, cars.
    private var echoing: Set<String> = []
    /// Headsets that disappear when they are not allowed to be hands-free.
    private var callOnly: Set<String> = []

    /// `cancelsEcho`: the phone removes the speaker's echo without the voice processor.
    func setup(on output: Output, cancelsEcho: Bool) -> Setup {
        guard !echoing.contains(output.id), !callOnly.contains(output.id) else { return .call }
        return switch output.kind {
        case .phone: cancelsEcho ? .media : .call
        case .headphones, .bluetoothMusic, .bluetoothCall: .media
        case .other: .call
        }
    }

    mutating func echoes(_ output: Output) { echoing.insert(output.id) }
    /// A headset that was only slow to answer gets another chance in the next call.
    mutating func startOver() { callOnly = [] }
    mutating func cannotPlayMusic(_ output: Output) { callOnly.insert(output.id) }
}
