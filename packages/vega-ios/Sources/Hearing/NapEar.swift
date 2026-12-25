import Foundation

/// Decides what may leave the phone: a sentence that a nap touched never does, also when it ends after waking.
struct NapEar {
    enum Verdict: Equatable { case forVega, keptHere, wakes }

    var isNapping = false {
        didSet { if isNapping { (keepsSentence, isOrdered) = (true, false) } }
    }
    /// The owner sent Vega to sleep and the host has not confirmed it yet. An older state may still say it is awake.
    var isOrdered = false {
        didSet { if isOrdered { keepsSentence = true } }
    }
    private var keepsSentence = false

    /// Sound may go to a service only then.
    var isAwake: Bool { !isNapping && !isOrdered }

    mutating func hear(_ event: Listener.Event) -> Verdict {
        if case .began = event { keepsSentence = !isAwake }
        guard keepsSentence else { return .forVega }
        if !isAwake, case .ended(_, let text) = event, WakeWord.isHeard(in: text) { return .wakes }
        return .keptHere
    }
}

/// The order to wake Vega. The words are those of `isWakeOrder` in `packages/web/server/lib/vega/nap-words.js`.
enum WakeWord {
    private static let names: Set = ["vega", "vegaa", "vegas", "veka", "weka", "wega", "vego", "vegan", "bega", "beka", "vegam", "vegacim", "mega"]
    private static let fillers: Set = ["hey", "hadi", "haydi", "tamam", "peki", "ok", "okay", "lutfen", "artik", "simdi", "sen", "biraz", "bakalim", "canim", "ya", "hemen", "ve"]
    private static let phrases: Set = ["uyan", "uyann", "u yan", "uyan uyan", "uyansana", "uyanabilirsin", "uyan bilirsin", "uyanir misin", "uyanabilir misin",
                                       "uykudan uyan", "uyku modundan cik", "uyku modunu kapat"]
    /// Real words of their own that dictation mishears the order as; they count only together with the name.
    private static let misheard: Set = ["uyar", "oyan", "uyen", "ayan", "uya", "duyan"]

    /// Only a whole sentence is the order: one that merely has the word in it is about something else.
    static func isHeard(in sentence: String) -> Bool {
        let words = sentence.lowercased(with: Locale(identifier: "tr")).replacing("ı", with: "i")
            .folding(options: .diacriticInsensitive, locale: nil)
            .split { !$0.isLetter && !$0.isNumber }.map(String.init)
        let phrase = words.filter { !names.contains($0) && !fillers.contains($0) }.joined(separator: " ")
        return phrases.contains(phrase) || (misheard.contains(phrase) && words.contains(where: names.contains))
    }
}
