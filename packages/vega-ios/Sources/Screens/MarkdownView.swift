import SwiftUI
import UIKit

/// What Vega wrote to be read: headings, lists, quotes, code and tables, in the type of the conversation.
struct MarkdownView: View, Equatable {
    private let blocks: [MarkdownBlock]

    init(_ text: String) { blocks = MarkdownBlock.parse(text) }

    fileprivate init(blocks: [MarkdownBlock]) { self.blocks = blocks }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in view(of: block) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func view(of block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(MarkdownBlock.inline(text))
                .font(level == 1 ? .title3.bold() : level == 2 ? .headline : .subheadline.bold())
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
                .textSelection(.enabled)
        case .paragraph(let text):
            Text(MarkdownBlock.inline(text)).textSelection(.enabled)
        case .code(let language, let text):
            CodeBlock(language: language, text: text)
        case .quote(let inner):
            // Erased, because a quote may hold another one.
            AnyView(MarkdownView(blocks: inner))
                .foregroundStyle(.secondary)
                .padding(.leading, 13)
                .overlay(alignment: .leading) { Capsule().fill(.quaternary).frame(width: 3) }
        case .list(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in ListItem(item: item) }
            }
        case .table(let header, let sides, let rows):
            MarkdownTable(header: header, sides: sides, rows: rows)
        case .rule:
            Divider()
        }
    }
}

private struct ListItem: View {
    let item: MarkdownBlock.Item

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            marker.foregroundStyle(.secondary).frame(minWidth: 14, alignment: .trailing)
            Text(MarkdownBlock.inline(item.text)).textSelection(.enabled)
        }
        .padding(.leading, CGFloat(min(item.depth, 4)) * 18)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var marker: some View {
        switch item.marker {
        case .bullet: Text("•").accessibilityHidden(true)
        case .number(let number): Text(number).monospacedDigit()
        case .task(let done):
            Image(systemName: done ? "checkmark.square.fill" : "square").accessibilityLabel(done ? "Tamamlandı" : "Tamamlanmadı")
        }
    }
}

private struct CodeBlock: View {
    let language: String
    let text: String
    @State private var isCopied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "Kod" : language).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button(action: copy) {
                    Image(systemName: isCopied ? "checkmark" : "square.on.square")
                        .font(.footnote)
                        .contentTransition(.symbolEffect(.replace))
                        .frame(width: 44, height: 36)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel(isCopied ? "Kopyalandı" : "Kodu kopyala")
            }
            .padding(.leading, 14)
            ScrollView(.horizontal) {
                Text(text)
                    .font(.footnote.monospaced())
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
            }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        }
        .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: 14))
        .sensoryFeedback(.success, trigger: isCopied) { _, copied in copied }
    }

    private func copy() {
        UIPasteboard.general.string = text
        withAnimation { isCopied = true }
        Task {
            try? await Task.sleep(for: .seconds(2))
            withAnimation { isCopied = false }
        }
    }
}

/// As wide as its cells need; a wide one scrolls sideways on its own.
private struct MarkdownTable: View {
    let header: [String]
    let sides: [MarkdownBlock.Side]
    let rows: [[String]]
    @ScaledMetric private var widestCell = 220.0

    var body: some View {
        ScrollView(.horizontal) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                row(header).fontWeight(.semibold)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    row(cells)
                }
            }
            .font(.subheadline)
            .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: 14))
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .clipShape(.rect(cornerRadius: 14))
    }

    private func row(_ cells: [String]) -> some View {
        GridRow {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                CellWidth(limit: widestCell) {
                    Text(MarkdownBlock.inline(cell)).monospacedDigit().multilineTextAlignment(textSide(index)).textSelection(.enabled)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .gridColumnAlignment(side(index))
            }
        }
    }

    private func side(_ index: Int) -> HorizontalAlignment {
        switch sides[index] {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    private func textSide(_ index: Int) -> TextAlignment {
        switch sides[index] {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }
}

/// Gives a text its own width up to a limit; a scroll view alone would never break its lines.
private struct CellWidth: Layout {
    let limit: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews[0].sizeThatFits(.unspecified)
        return ideal.width <= limit ? ideal : subviews[0].sizeThatFits(ProposedViewSize(width: limit, height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: limit, height: nil))
    }
}
