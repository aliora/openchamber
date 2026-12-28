import SwiftUI

/// Something Vega or one of its jobs asks. A tap on the only question's option answers at once; more are sent together.
struct QuestionCard: View {
    let item: PendingItem
    /// An answer given without a line is neither sent nor kept for later.
    let isOnline: Bool
    let isSent: Bool
    let onAnswer: (QuestionAnswers) -> Void
    @State private var answers = QuestionAnswers()
    @FocusState private var written: String?

    private var questions: [Question] { item.asked }
    private var isSingle: Bool { questions.count == 1 }
    private var answersAtOnce: Bool { isSingle && !questions[0].multiple }

    private var context: [String] {
        let texts = questions.map(\.text)
        return [item.title, item.detail ?? ""].filter { !$0.isEmpty && !texts.contains($0) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Label(item.jobId == "vega" ? "Vega soruyor" : "Bir iş soruyor", systemImage: "questionmark.bubble.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.tint)
                if isSingle { heading(questions[0]) }
                ForEach(context, id: \.self) { Text($0).font(.callout).foregroundStyle(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            ForEach(answers.active(of: questions)) { question in
                VStack(alignment: .leading, spacing: 8) {
                    if !isSingle { heading(question).padding(.top, 4) }
                    choices(question)
                }
            }
            if !answersAtOnce {
                Button("Gönder", action: send)
                    .buttonStyle(WideButton(fill: .accentColor, ink: .white))
                    .disabled(!answers.isComplete(for: questions))
                    .accessibilityIdentifier("send-answers")
            }
            if !isOnline { Text("Bağlantı yok. Gelince cevaplayabilirsin.").font(.footnote) }
        }
        .disabled(isSent || !isOnline)
        .opacity(isSent || !isOnline ? 0.6 : 1)
        .card(tint: .accentColor)
        .animation(.easeInOut(duration: 0.18), value: answers)
    }

    private func heading(_ question: Question) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if !isSingle, let title = question.title { Text(title).font(.footnote).foregroundStyle(.secondary) }
            Text(question.text)
                .font(isSingle ? .title3.weight(.semibold) : .headline)
                .accessibilityAddTraits(.isHeader)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func choices(_ question: Question) -> some View {
        if let url = question.url { Link(destination: url) { Label("Bağlantıyı aç", systemImage: "arrow.up.right") }.frame(minHeight: 44) }
        ForEach(question.options) { option in
            let isPicked = answers.isPicked(option, of: question)
            Button { pick(option, of: question) } label: {
                OptionRow(option: option, isPicked: isPicked, mark: answersAtOnce ? nil : question.multiple ? "checkmark.square.fill" : "checkmark.circle.fill",
                          emptyMark: question.multiple ? "square" : "circle")
            }
            .buttonStyle(OptionStyle(isPicked: isPicked))
            .accessibilityAddTraits(isPicked ? .isSelected : [])
        }
        if question.custom { field(question) }
    }

    private func field(_ question: Question) -> some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(question.options.isEmpty ? "Yanıtını yaz" : "Başka bir şey yaz",
                      text: Binding { answers.words(for: question) } set: { answers.write($0, for: question) }, axis: .vertical)
                .lineLimit(1...4)
                .focused($written, equals: question.key)
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(Color(.tertiarySystemBackground), in: .rect(cornerRadius: 22))
                .accessibilityIdentifier(isSingle ? "answer" : "answer-\(question.key)")
            if answersAtOnce {
                let isReady = answers.isComplete(for: questions)
                RoundButton(title: "Yanıtla", symbol: "arrow.up", fill: .accentColor, ink: .white, action: send)
                    .disabled(!isReady)
                    .opacity(isReady ? 1 : 0.4)
            }
        }
    }

    private func pick(_ option: Question.Option, of question: Question) {
        guard answersAtOnce else { return answers.pick(option, of: question) }
        var answer = QuestionAnswers()
        answer.pick(option, of: question)
        written = nil
        onAnswer(answer)
    }

    private func send() {
        written = nil
        onAnswer(answers)
    }
}

private struct OptionRow: View {
    let option: Question.Option
    let isPicked: Bool
    /// Nil when a tap answers at once.
    let mark: String?
    let emptyMark: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let mark {
                Image(systemName: isPicked ? mark : emptyMark)
                    .foregroundStyle(isPicked ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(option.label).font(.body.weight(.medium))
                if let description = option.description { Text(description).font(.footnote).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct OptionStyle: ButtonStyle {
    let isPicked: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .background(Color.accentColor.opacity(isPicked || configuration.isPressed ? 0.26 : 0.12), in: .rect(cornerRadius: 24))
            .contentShape(.rect(cornerRadius: 24))
    }
}

/// What is left of a question card: the question, and under it the words of the user.
struct AnsweredQuestion: View {
    let pairs: [Line.Reply.Pair]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(pairs.enumerated()), id: \.offset) { _, pair in
                VStack(alignment: .leading, spacing: 3) {
                    Text(pair.question).font(.footnote).foregroundStyle(.secondary)
                    Text(pair.answer).textSelection(.enabled)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(pair.question) Sen: \(pair.answer)")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Color.accentColor.opacity(0.22), in: UnevenRoundedRectangle(cornerRadii: LineRow.bubble))
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }
}

extension View {
    func card(tint: Color) -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(tint.opacity(0.08), in: .rect(cornerRadius: 20))
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
    }
}
