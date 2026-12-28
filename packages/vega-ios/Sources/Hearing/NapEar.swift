import Foundation

/// Decides what happens to a sentence. One that a nap touched is only written down, also when it ends after waking.
struct NapEar {
    enum Verdict: Equatable {
        case forVega, keptHere
        case note(Utterance)
        case wakes(Utterance)
    }

    var isNapping = false {
        didSet { if isNapping { (keepsSentence, isOrdered) = (true, false) } }
    }
    /// The owner sent Vega to sleep and the host has not confirmed it yet. An older state may still say it is awake.
    var isOrdered = false {
        didSet { if isOrdered { keepsSentence = true } }
    }
    private var keepsSentence = false
    private var startedAt = Date()

    /// Sound may go to a service only then.
    var isAwake: Bool { !isNapping && !isOrdered }

    mutating func hear(_ event: Listener.Event) -> Verdict {
        if case .began(_, let date) = event { (keepsSentence, startedAt) = (!isAwake, date) }
        guard keepsSentence else { return .forVega }
        guard case .ended(let id, let text) = event, !text.isEmpty else { return .keptHere }
        let sentence = Utterance(id: id, text: text, startedAt: startedAt)
        return !isAwake && WakeWord.isHeard(in: text) ? .wakes(sentence) : .note(sentence)
    }
}

/// The order to wake Vega, which also answers to "Vex", by the rules of `wakeOrder` in `packages/web/server/lib/vega/nap-words.js`. The name has to
/// be in it, since anybody says "uyan" in a room.
enum WakeWord {
    private static let name = "vega"
    private static let names: Set = ["vega", "vegaa", "vegas", "veka", "weka", "wega", "vego", "vegan", "bega", "beka", "vegam", "vegacim", "mega",
                                     "vex", "vexx", "veks", "vecks", "vek", "wex", "weks", "wek", "bex", "beks", "fex", "feks", "vexim", "veksim", "vexcim", "vexcigim"]
    private static let nameSuffixes = ["yi", "ya", "ye", "nin", "da", "dan", "yla", "i", "e", "in", "te", "ten", "le"]
    private static let fillers: Set = ["hey", "hadi", "haydi", "tamam", "peki", "ok", "okay", "lutfen", "artik", "simdi", "sen", "biraz", "bakalim", "canim", "ya", "hemen", "ve"]
    private static let phrases: Set = ["uyan", "uyann", "u yan", "uyan uyan", "uyansana", "uyanabilirsin", "uyan bilirsin", "uyanir misin", "uyanabilir misin",
                                       "uykudan uyan", "uyku modundan cik", "uyku modunu kapat",
                                       // Words of their own that dictation mishears the order as.
                                       "uyar", "oyan", "uyen", "ayan", "uya", "duyan"]
    /// `SLEEP_PHRASES`: "uyan ve uyu" orders no waking.
    private static let sleep: Set = ["uyu", "uyuu", "uyuuu", "uyuy", "uyusana", "uyuyabilirsin"]

    static func isHeard(in text: String) -> Bool {
        isOrder(words(text)) || sentences(text).contains { sentence in
            let list = words(sentence)
            return isOrder(list) || list.suffix(2) == [name, "uyan"] || isOrderBeforeComma(sentence) || isOrderWithMore(list)
        }
    }

    /// Lower case without Turkish letters; the name is `name`, whatever its spelling and suffix.
    private static func words(_ text: String) -> [String] {
        let list = text.lowercased(with: Locale(identifier: "tr")).replacing("ı", with: "i")
            .folding(options: .diacriticInsensitive, locale: nil)
            .split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }.map { isName(String($0)) ? name : String($0) }
        return list.enumerated().filter { index, word in !(nameSuffixes.contains(word) && index > 0 && list[index - 1] == name) }.map(\.element)
    }

    private static func isName(_ word: String) -> Bool {
        names.contains(word) || nameSuffixes.contains { word.hasSuffix($0) && names.contains(String(word.dropLast($0.count))) }
    }

    /// The name and the order with nothing but small words beside them.
    private static func isOrder(_ list: [String]) -> Bool {
        var said = list.filter { $0 != name && !fillers.contains($0) }
        if said.count > 1, said.first == "bir" { said.removeFirst() }
        return list.contains(name) && phrases.contains(said.joined(separator: " "))
    }

    /// The point in "09.00" ends no sentence.
    private static func sentences(_ text: String) -> [String] {
        text.replacing(/[.!?…]\s+/) { "\($0.output)\n" }.split(separator: "\n").map(String.init)
    }

    /// "Vega uyan, …", when the rest is not about the words themselves ("Vega uyan, dedim").
    private static func isOrderBeforeComma(_ sentence: String) -> Bool {
        let clauses = sentence.split(separator: /,\s+/, omittingEmptySubsequences: false).map { words(String($0)) }
        return (1..<max(1, clauses.count)).contains { length in
            let next = clauses[length...].joined().first
            return !(next.map(isQuote) ?? false) && isOrder(Array(clauses[..<length].joined()))
        }
    }

    /// "Vega uyan ve …" or "Vega uyan dediklerimi …".
    private static func isOrderWithMore(_ list: [String]) -> Bool {
        guard let start = list.firstIndex(where: { $0 == name || !fillers.contains($0) }), isOrder(Array(list[start...].prefix(2))) else { return false }
        let rest = Array(list[start...].dropFirst(2))
        guard let next = rest.first else { return false }
        return next == "ve" ? rest.count > 1 && !sleep.contains(rest[1]) : isWhatWasSaid(next) && !isQuote(next)
    }

    private static func isQuote(_ word: String) -> Bool {
        word.wholeMatch(of: /diy\w*|dey\w*|der|ders\w*|derk\w*|des\w*|dem\w*|den\w*|dedi(m|n|k|niz|ler)?|dedig\w*de/) != nil
    }

    private static func isWhatWasSaid(_ word: String) -> Bool {
        word.wholeMatch(of: /(dedi|soyledi|istedi|anlatti|yazdi)(k|g)\w*|not\w*|hepsini/) != nil
    }
}
