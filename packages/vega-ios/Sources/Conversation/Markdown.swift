import Foundation

/// The parts of a Markdown text, as far as a chat needs them.
enum MarkdownBlock: Equatable {
    struct Item: Equatable {
        enum Marker: Equatable { case bullet, number(String), task(done: Bool) }
        let depth: Int
        let marker: Marker
        var text: String
    }

    enum Side: Equatable { case leading, center, trailing }

    case heading(level: Int, text: String)
    case paragraph(String)
    case code(language: String, text: String)
    case quote([MarkdownBlock])
    case list([Item])
    case table(header: [String], sides: [Side], rows: [[String]])
    case rule

    static func parse(_ text: String) -> [MarkdownBlock] {
        var reader = Reader(lines: text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n"))
        return reader.blocks()
    }

    private struct Reader {
        let lines: [String]
        var index = 0
        var found: [MarkdownBlock] = []
        var paragraph: [String] = []

        mutating func blocks() -> [MarkdownBlock] {
            while index < lines.count {
                let line = lines[index]
                let bare = line.trimmingCharacters(in: .whitespaces)
                if bare.isEmpty {
                    endParagraph()
                    index += 1
                } else if let fence = ["```", "~~~"].first(where: bare.hasPrefix) {
                    endParagraph()
                    code(fence, opening: bare)
                } else if let heading = bare.wholeMatch(of: /(#{1,6})\s+(.*?)\s*#*/) {
                    add(.heading(level: heading.1.count, text: String(heading.2)))
                } else if bare.wholeMatch(of: /(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}/) != nil {
                    add(.rule)
                } else if bare.hasPrefix(">") {
                    endParagraph()
                    quote()
                } else if Self.item(line) != nil {
                    endParagraph()
                    list()
                } else if bare.contains("|"), let sides = sides(after: index), sides.count == Self.cells(bare).count {
                    endParagraph()
                    table(Self.cells(bare), sides)
                } else {
                    paragraph.append(bare)
                    index += 1
                }
            }
            endParagraph()
            return found
        }

        private mutating func add(_ block: MarkdownBlock) {
            endParagraph()
            found.append(block)
            index += 1
        }

        private mutating func endParagraph() {
            if !paragraph.isEmpty { found.append(.paragraph(paragraph.joined(separator: "\n"))) }
            paragraph = []
        }

        /// A fence that never closes takes the rest, as it does while a text is still being written.
        private mutating func code(_ fence: String, opening: String) {
            let language = opening.drop { "`~".contains($0) }.trimmingCharacters(in: .whitespaces)
            let indent = lines[index].prefix { $0 == " " }.count
            var body: [String] = []
            index += 1
            while index < lines.count {
                let line = lines[index]
                index += 1
                if line.trimmingCharacters(in: .whitespaces).hasPrefix(fence) { break }
                body.append(String(line.dropFirst(min(indent, line.prefix { $0 == " " }.count))))
            }
            found.append(.code(language: language, text: body.joined(separator: "\n")))
        }

        private mutating func quote() {
            var inner: [String] = []
            while index < lines.count {
                let bare = lines[index].trimmingCharacters(in: .whitespaces)
                guard bare.hasPrefix(">") else { break }
                let rest = bare.dropFirst()
                inner.append(String(rest.hasPrefix(" ") ? rest.dropFirst() : rest))
                index += 1
            }
            var reader = Reader(lines: inner)
            found.append(.quote(reader.blocks()))
        }

        private mutating func list() {
            var items: [Item] = []
            var indents: [Int] = []
            while index < lines.count {
                let line = lines[index]
                if let (indent, marker, text) = Self.item(line) {
                    while let last = indents.last, indent < last { indents.removeLast() }
                    if indents.last.map({ indent > $0 }) ?? true { indents.append(indent) }
                    items.append(Item(depth: indents.count - 1, marker: marker, text: text))
                    index += 1
                } else if line.trimmingCharacters(in: .whitespaces).isEmpty, index + 1 < lines.count, Self.item(lines[index + 1]) != nil {
                    index += 1
                } else if line.hasPrefix("  "), !line.trimmingCharacters(in: .whitespaces).isEmpty,
                          !line.trimmingCharacters(in: .whitespaces).hasPrefix("```"), !items.isEmpty {
                    items[items.count - 1].text += "\n" + line.trimmingCharacters(in: .whitespaces)
                    index += 1
                } else {
                    break
                }
            }
            found.append(.list(items))
        }

        private mutating func table(_ header: [String], _ sides: [Side]) {
            var rows: [[String]] = []
            index += 2
            while index < lines.count {
                let bare = lines[index].trimmingCharacters(in: .whitespaces)
                guard bare.contains("|") else { break }
                let cells = Self.cells(bare)
                rows.append((0..<header.count).map { $0 < cells.count ? cells[$0] : "" })
                index += 1
            }
            found.append(.table(header: header, sides: sides, rows: rows))
        }

        private func sides(after index: Int) -> [Side]? {
            guard index + 1 < lines.count else { return nil }
            let line = lines[index + 1].trimmingCharacters(in: .whitespaces)
            guard line.contains("-"), line.contains("|") || line.contains(":") else { return nil }
            var sides: [Side] = []
            for cell in Self.cells(line) {
                guard cell.wholeMatch(of: /:?-+:?/) != nil else { return nil }
                sides.append(cell.hasSuffix(":") ? (cell.hasPrefix(":") ? .center : .trailing) : .leading)
            }
            return sides
        }

        private static func item(_ line: String) -> (indent: Int, Item.Marker, String)? {
            guard let match = line.replacingOccurrences(of: "\t", with: "    ").wholeMatch(of: /( *)([-*+•]|\d{1,4}[.)])\s+(.+)/) else { return nil }
            let indent = match.1.count
            let text = String(match.3)
            if match.2.first!.isNumber { return (indent, .number(match.2.dropLast() + "."), text) }
            if let task = text.wholeMatch(of: /\[([ xX])\]\s+(.*)/) { return (indent, .task(done: task.1 != " "), String(task.2)) }
            return (indent, .bullet, text)
        }

        private static func cells(_ line: String) -> [String] {
            var cells = [""]
            var isEscaped = false, isCode = false
            for letter in line {
                if isEscaped {
                    cells[cells.count - 1] += letter == "|" ? "|" : "\\\(letter)"
                    isEscaped = false
                } else if letter == "\\" {
                    isEscaped = true
                } else if letter == "|", !isCode {
                    cells.append("")
                } else {
                    if letter == "`" { isCode.toggle() }
                    cells[cells.count - 1].append(letter)
                }
            }
            if isEscaped { cells[cells.count - 1] += "\\" }
            cells = cells.map { $0.trimmingCharacters(in: .whitespaces) }
            if line.hasPrefix("|") { cells.removeFirst() }
            if line.hasSuffix("|"), cells.last == "" { cells.removeLast() }
            return cells
        }
    }

    private static let links: Set<String> = ["http", "https", "mailto", "tel"]

    /// Bold, italic, code and links inside a line. A link that is not an address of the web is plain text.
    static func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var result = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        for run in result.runs {
            if let link = run.link, !links.contains(link.scheme?.lowercased() ?? "") { result[run.range].link = nil }
        }
        let plain = String(result.characters)
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        for match in detector?.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) ?? [] {
            guard let url = match.url, links.contains(url.scheme?.lowercased() ?? ""), let range = Range(match.range, in: plain),
                  plain[range].contains("://") || url.scheme == "mailto" else { continue }
            let start = result.index(result.startIndex, offsetByCharacters: plain.distance(from: plain.startIndex, to: range.lowerBound))
            let end = result.index(start, offsetByCharacters: plain.distance(from: range.lowerBound, to: range.upperBound))
            if result[start..<end].runs.allSatisfy({ $0.link == nil }) { result[start..<end].link = url }
        }
        return result
    }
}
