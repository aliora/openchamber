import Foundation

/// Keeps the microphone's sound from everyone who listens while Vega's own voice is in it.
enum TurnTaking {
    enum Ear {
        case open
        /// Her voice is over, but what is left of it in the room may not begin a sentence. A word said now is kept as the
        /// beginning of the user's.
        case settling
        case closed
    }

    /// The microphone still gets the end of the last word that long, and the loudest part of its echo.
    private static let ending: TimeInterval = 0.15
    /// Then a furnished room is quieter than what begins a sentence.
    private static let settled: TimeInterval = 0.3
    /// The next sentence of the same turn is on its way. A host that forgets to end the turn may not deafen the phone.
    private static let longestPause: TimeInterval = 2.5

    /// `sinceVoice`: how long after Vega's last sample the sound was recorded. `latency`: how late the output plays.
    static func ear(sinceVoice: TimeInterval, isMidTurn: Bool, latency: TimeInterval) -> Ear {
        if sinceVoice < latency + ending || (isMidTurn && sinceVoice < longestPause) { return .closed }
        return sinceVoice < latency + settled ? .settling : .open
    }
}
