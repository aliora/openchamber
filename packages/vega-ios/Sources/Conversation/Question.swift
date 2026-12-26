import Foundation

/// One thing to answer: options to tap, words to write, or both.
struct Question: Codable, Equatable, Identifiable {
    struct Option: Codable, Equatable, Identifiable {
        let value: String
        let label: String
        var description: String?

        var id: String { value }
    }

    /// Asked only when an earlier answer is (`eq`) or is not (`neq`) this value.
    struct Condition: Codable, Equatable {
        let key: String
        let op: String
        let value: String
    }

    let key: String
    var title: String?
    let text: String
    var options: [Option] = []
    var multiple = false
    /// The user may write an answer of their own.
    var custom = true
    var required = false
    var url: URL?
    var when: [Condition]?

    var id: String { key }
}

extension Question {
    private enum CodingKeys: String, CodingKey { case key, title, text, options, multiple, custom, required, url, when }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        key = try fields.decode(String.self, forKey: .key)
        text = try fields.decode(String.self, forKey: .text)
        title = try? fields.decodeIfPresent(String.self, forKey: .title)
        options = (try? fields.decodeIfPresent(Lossy<Option>.self, forKey: .options))?.items ?? []
        multiple = (try? fields.decodeIfPresent(Bool.self, forKey: .multiple)) ?? false
        custom = options.isEmpty || ((try? fields.decodeIfPresent(Bool.self, forKey: .custom)) ?? true)
        required = (try? fields.decodeIfPresent(Bool.self, forKey: .required)) ?? false
        url = try? fields.decodeIfPresent(URL.self, forKey: .url)
        when = try? fields.decodeIfPresent([Condition].self, forKey: .when)
    }
}

extension PendingItem {
    /// The questions of the card; an older server puts its one question in the title.
    var asked: [Question] {
        guard let questions, !questions.items.isEmpty else { return [Question(key: "answer", text: title)] }
        return questions.items
    }
}

/// What the user picked and wrote on a question card.
struct QuestionAnswers: Equatable {
    private var picked: [String: [String]] = [:]
    private var written: [String: String] = [:]

    func isPicked(_ option: Question.Option, of question: Question) -> Bool { picked[question.key]?.contains(option.value) == true }

    func words(for question: Question) -> String { written[question.key] ?? "" }

    mutating func pick(_ option: Question.Option, of question: Question) {
        let earlier = picked[question.key] ?? []
        if earlier.contains(option.value) {
            picked[question.key] = earlier.filter { $0 != option.value }
        } else {
            picked[question.key] = question.multiple ? earlier + [option.value] : [option.value]
            if !question.multiple { written[question.key] = nil }
        }
    }

    mutating func write(_ words: String, for question: Question) {
        written[question.key] = words
        if !question.multiple, !words.isEmpty { picked[question.key] = nil }
    }

    /// The questions that are asked with the answers so far.
    func active(of questions: [Question]) -> [Question] {
        questions.reduce(into: []) { active, question in
            let isAsked = (question.when ?? []).allSatisfy { condition in
                guard let earlier = active.first(where: { $0.key == condition.key }) else { return false }
                let values = given(earlier)
                return !values.isEmpty && values.contains(condition.value) == (condition.op == "eq")
            }
            if isAsked { active.append(question) }
        }
    }

    func isComplete(for questions: [Question]) -> Bool {
        let active = active(of: questions)
        return active.contains { !given($0).isEmpty } && active.allSatisfy { !$0.required || !given($0).isEmpty }
    }

    func values(of questions: [Question]) -> [String: Any] {
        active(of: questions).reduce(into: [:]) { values, question in
            let answer = given(question)
            guard let first = answer.first else { return }
            values[question.key] = question.multiple ? answer : first
        }
    }

    func text(of questions: [Question]) -> String {
        active(of: questions).flatMap { question in
            given(question).map { value in question.options.first { $0.value == value }?.label ?? value }
        }.joined(separator: ", ")
    }

    private func given(_ question: Question) -> [String] {
        let words = words(for: question).trimmingCharacters(in: .whitespacesAndNewlines)
        let tapped = question.options.map(\.value).filter { picked[question.key]?.contains($0) == true }
        return words.isEmpty ? tapped : tapped + [words]
    }
}
