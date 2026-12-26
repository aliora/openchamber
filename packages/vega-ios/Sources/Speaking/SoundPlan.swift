import Foundation

/// Decides how a call sounds on what it plays through, and whether the microphone hears Vega there. It then rests while
/// she speaks, because cancelling her voice would make everything sound like a phone call.
struct SoundPlan {
    enum Setup: String {
        /// Sounds like music. Bluetooth plays in A2DP, and the phone's own microphone listens unless the headphones record
        /// in high quality.
        case media
        /// The voice processor and Bluetooth's hands-free profile, for headsets that can do nothing else.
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

    func setup(on output: Output) -> Setup { callOnly.contains(output.id) ? .call : .media }

    /// `cancelsEcho`: the phone removes the speaker's echo without the voice processor.
    func takesTurns(on output: Output, cancelsEcho: Bool) -> Bool {
        guard setup(on: output) == .media else { return false }
        return switch output.kind {
        case _ where echoing.contains(output.id): true
        case .phone: !cancelsEcho
        case .headphones, .bluetoothMusic, .bluetoothCall: false
        case .other: true
        }
    }

    mutating func echoes(_ output: Output) { echoing.insert(output.id) }
    /// A headset that was only slow to answer gets another chance in the next call.
    mutating func startOver() { callOnly = [] }
    mutating func cannotPlayMusic(_ output: Output) { callOnly.insert(output.id) }
}
