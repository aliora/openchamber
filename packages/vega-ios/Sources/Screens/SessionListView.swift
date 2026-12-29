import SwiftUI

/// The sessions of every machine, or of `machine` alone. `top` stands above them.
struct SessionListView<Top: View>: View {
    let conversation: Conversation
    let machine: String?
    let search: String
    @ViewBuilder let top: () -> Top
    @State private var older = 0
    @State private var question: SessionQuestion?
    @State private var elsewhere: String?

    /// What is older than a week opens in pieces of this many.
    private static var piece: Int { 50 }

    var body: some View {
        let hosts = conversation.machines.filter { machine == nil || $0.id == machine }
        let list = SessionList(conversation.listed, machine: machine, search: search, older: search.isEmpty ? older : max(older, Self.piece))
        List {
            if let stale = staleness(of: hosts) {
                Label(stale, systemImage: "wifi.slash").font(.subheadline).foregroundStyle(Color.quiet).plainRow()
            }
            top()
            ForEach(list.parts) { part in
                ListHeading(title: part.group.title, symbol: part.group.symbol, isUrgent: part.group == .waiting)
                ForEach(part.lines) { line in
                    SessionListRow(conversation: conversation, line: line, group: part.group, question: $question, elsewhere: $elsewhere)
                }
            }
            if list.hidden > 0 {
                Button { older = max(older, search.isEmpty ? 0 : Self.piece) + Self.piece } label: {
                    Label("Daha eskiler (\(list.hidden))", systemImage: "chevron.down").font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
                }
                .tint(.accentColor)
                .plainRow()
                .accessibilityIdentifier("older-sessions")
            }
        }
        .listStyle(.plain)
        // Large text under the heading would show through the soft edge.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .environment(\.defaultMinListRowHeight, 44)
        .overlay {
            if list.isEmpty {
                if !search.isEmpty {
                    ContentUnavailableView.search(text: search)
                } else if conversation.isOnline, !hosts.isEmpty, hosts.allSatisfy(\.online) {
                    ContentUnavailableView("Oturum yok", systemImage: "rectangle.stack")
                }
            }
        }
        .asksAboutSession($question, conversation: conversation)
        .opensInOpenChamber($elsewhere)
        .onChange(of: machine) { older = 0 }
        .onAppear(perform: conversation.directory.appeared)
        .onDisappear(perform: conversation.directory.disappeared)
    }

    /// Among several machines the button of the one that is away says so.
    private func staleness(of hosts: [SessionHost]) -> String? {
        if !conversation.isOnline {
            guard let readAt = hosts.compactMap(\.readAt).max() else { return "Bağlantı yok" }
            return "Bağlantı yok, son liste \(Date(timeIntervalSince1970: readAt / 1000).listTime)"
        }
        guard hosts.count == 1, !hosts[0].online else { return nil }
        return hosts[0].staleness
    }
}

extension SessionList.Group {
    var title: String {
        switch self {
        case .waiting: "Seni bekleyen"
        case .running: "Çalışıyor"
        case .today: "Bugün"
        case .yesterday: "Dün"
        case .week: "Bu hafta"
        case .older: "Daha eski"
        }
    }

    var symbol: String {
        switch self {
        case .waiting: "hand.raised.fill"
        case .running: "play.circle"
        case .today: "sun.max"
        case .yesterday: "moon"
        case .week: "calendar"
        case .older: "clock.arrow.circlepath"
        }
    }
}

/// A heading that scrolls with its rows.
struct ListHeading: View {
    let title: String
    let symbol: String
    var isUrgent = false

    var body: some View {
        // A `Label` in a list keeps a wide column for its icon.
        HStack(spacing: 7) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(title)
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(isUrgent ? Color(light: 0xC93400, dark: 0xFF9F0A) : .quiet)
        .padding(.top, 12)
        .plainRow()
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// Space parts the rows, not lines.
    func plainRow(vertical: CGFloat = 4) -> some View {
        listRowSeparator(.hidden).listRowInsets(EdgeInsets(top: vertical, leading: 20, bottom: vertical, trailing: 20))
    }
}

/// One session with everything a tap, a long press and a swipe do to it.
struct SessionListRow: View {
    let conversation: Conversation
    let line: SessionList.Line
    let group: SessionList.Group?
    @Binding var question: SessionQuestion?
    @Binding var elsewhere: String?
    var onOpen: () -> Void = {}

    var body: some View {
        let isMuted = conversation.isMuted(line)
        Button {
            guard conversation.show(line.place) else { return elsewhere = line.place.sessionId }
            onOpen()
        } label: {
            SessionLine(line: line, group: group, isMuted: isMuted, isShown: conversation.session?.place == line.place, isReachable: line.isOnline && conversation.isOnline)
        }
        .tint(.primary)
        .contextMenu { if !isLoose { actions(isMuted) } }
        .swipeActions(allowsFullSwipe: false) {
            if conversation.directory.hasEverySession, !isLoose {
                Button("Arşivle", systemImage: "archivebox") { conversation.directory.order(.archive, line.place) }.tint(.indigo)
            }
            if conversation.canMute, !isLoose { mute(isMuted).tint(.gray) }
        }
        .plainRow(vertical: group == .waiting ? 14 : 10)
        .listRowBackground(background)
    }

    /// No machine has a session behind it.
    private var isLoose: Bool { line.place == .videos }

    @ViewBuilder private var background: some View {
        if group == .waiting {
            RoundedRectangle(cornerRadius: 18).fill(Color(light: 0xFFF1E3, dark: 0x3A2408)).padding(.horizontal, 10).padding(.vertical, 4)
        } else {
            Color.clear
        }
    }

    @ViewBuilder private func actions(_ isMuted: Bool) -> some View {
        let directory = conversation.directory
        if directory.hasEverySession {
            Button("Yeniden adlandır", systemImage: "pencil") { question = .rename(line.place, line.row.title) }
            if line.row.unread != true, line.row.parentID == nil {
                Button("Okunmadı yap", systemImage: "envelope.badge") { directory.order(.markUnread, line.place) }
            }
        }
        if conversation.canMute { mute(isMuted) }
        Button("Vega'ya sor", systemImage: "waveform") {
            conversation.askVega(about: line.row.title)
            onOpen()
        }
        if directory.hasEverySession {
            Button("Arşivle", systemImage: "archivebox") { directory.order(.archive, line.place) }
            Button("Sil", systemImage: "trash", role: .destructive) { question = .delete(line.place, line.row.title) }
        }
    }

    private func mute(_ isMuted: Bool) -> some View {
        Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell" : "bell.slash") {
            conversation.mute(line.place, !isMuted)
        }
    }
}

/// The machine's picture with how the session stands in its corner, the title, and what there is to say about it.
private struct SessionLine: View {
    let line: SessionList.Line
    let group: SessionList.Group?
    let isMuted: Bool
    /// It is the session under the menu.
    let isShown: Bool
    let isReachable: Bool
    @ScaledMetric private var scaledTile: CGFloat = 40
    @Environment(\.dynamicTypeSize) private var textSize

    private var row: SessionRow { line.row }
    private var isWaiting: Bool { group == .waiting }
    private var tile: CGFloat { min(scaledTile, 64) }

    /// The heading already names the day.
    private var time: String? {
        let date = Date(timeIntervalSince1970: row.updatedAt / 1000)
        let turkish = Locale(identifier: "tr")
        switch group {
        case .running: return nil
        case .today, .yesterday: return date.formatted(.dateTime.hour().minute().locale(turkish))
        case .week: return date.formatted(.dateTime.weekday(.abbreviated).locale(turkish))
        case .waiting, .older, nil: return date.listTime
        }
    }

    var body: some View {
        content
            .contentShape(.rect)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([row.title, row.status.label, line.note.map(\.text).flatMap { $0 == row.status.label ? nil : $0 }, line.machine.label, time].compactMap { $0 }.joined(separator: ", "))
            .accessibilityValue([row.unread == true ? "Okunmadı" : nil, isMuted ? "Susturuldu" : nil, isReachable ? nil : "Makine kapalı"].compactMap { $0 }.joined(separator: ", "))
            .accessibilityAddTraits(isShown ? .isSelected : [])
    }

    @ViewBuilder private var content: some View {
        if textSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 12) {
                    picture
                    Spacer(minLength: 0)
                    marks
                }
                words(titleLines: 4)
            }
        } else {
            HStack(alignment: line.note == nil ? .center : .top, spacing: 12) {
                picture
                words(titleLines: 2)
                marks
            }
        }
    }

    private func words(titleLines: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(row.title).font(.body.weight(isShown ? .bold : .semibold)).foregroundStyle(isReachable ? Color.primary : .quiet).lineLimit(titleLines)
            if let note = line.note {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: note.symbol).font(.footnote)
                    Text(note.text).font(.subheadline).lineLimit(titleLines / 2)
                }
                .foregroundStyle(isWaiting ? Color(light: 0xA83200, dark: 0xFFB340) : .quiet)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var marks: some View {
        HStack(spacing: 5) {
            if isMuted { Image(systemName: "bell.slash.fill").font(.caption) }
            if let time { Text(time).font(.subheadline).monospacedDigit().lineLimit(1).fixedSize() }
        }
        .foregroundStyle(isWaiting ? Color(light: 0xA83200, dark: 0xFFB340) : .quiet)
    }

    private var picture: some View {
        MachineFace(machine: line.machine, size: tile * 0.55)
            .foregroundStyle(isWaiting ? Color(light: 0x8A2B00, dark: 0xFFC56B) : Color(light: 0x3A3A3E, dark: 0xE4E4E8))
            .frame(width: tile, height: tile)
            .background(isWaiting ? Color(light: 0xFFDFC0, dark: 0x5A390F) : Color(light: 0xEEEEF0, dark: 0x1F1F22), in: .rect(cornerRadius: tile * 0.3))
            .opacity(isReachable ? 1 : 0.5)
            .overlay(alignment: .bottomTrailing) { if let badge { Badge(kind: badge, size: tile * 0.45, isOnCard: isWaiting).offset(x: 4, y: 4) } }
    }

    private var badge: Badge.Kind? {
        if row.status == .waiting || line.hasWaiting { return .waiting }
        if row.status == .running || line.running > 0 { return .running }
        if row.status == .error { return .error }
        return row.unread == true ? .unread : nil
    }
}

/// Shape and colour both tell them apart.
private struct Badge: View {
    enum Kind { case waiting, running, error, unread }

    let kind: Kind
    let size: CGFloat
    let isOnCard: Bool

    var body: some View {
        Circle().fill(color).overlay {
            if let symbol { Image(systemName: symbol).font(.system(size: size * 0.52, weight: .bold)).foregroundStyle(.white) }
        }
        .frame(width: kind == .unread ? size * 0.75 : size, height: kind == .unread ? size * 0.75 : size)
        .padding(2)
        .background(isOnCard ? Color(light: 0xFFF1E3, dark: 0x3A2408) : Color(.systemBackground), in: .circle)
    }

    private var symbol: String? {
        switch kind {
        case .waiting: "questionmark"
        case .running: "play.fill"
        case .error: "xmark"
        case .unread: nil
        }
    }

    private var color: Color {
        switch kind {
        case .waiting: Color(rgb: 0xC93400)
        case .running: Color(rgb: 0x1F8A3B)
        case .error: Color(rgb: 0xD70015)
        case .unread: Color(light: 0x007AFF, dark: 0x0A84FF)
        }
    }
}

extension SessionHost {
    /// Why its list may be behind.
    var staleness: String {
        guard let readAt else { return "Ulaşılamıyor" }
        return "Ulaşılamıyor, son liste \(Date(timeIntervalSince1970: readAt / 1000).listTime)"
    }
}

extension Date {
    /// The hour today, then the day.
    var listTime: String {
        let turkish = Locale(identifier: "tr")
        if Calendar.current.isDateInToday(self) { return formatted(.dateTime.hour().minute().locale(turkish)) }
        if Calendar.current.isDateInYesterday(self) { return "Dün" }
        return formatted(.dateTime.day().month(.abbreviated).locale(turkish))
    }
}

extension Date {
    /// The hour, with its day unless that is today.
    var readTime: String {
        let hour = formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute().locale(Locale(identifier: "tr")))
        return Calendar.current.isDateInToday(self) ? hour : "\(listTime) \(hour)"
    }
}

/// What has to be asked before a session is changed.
enum SessionQuestion: Equatable {
    case rename(SessionPlace, String), delete(SessionPlace, String)
}

extension View {
    func asksAboutSession(_ question: Binding<SessionQuestion?>, conversation: Conversation) -> some View {
        modifier(SessionQuestions(question: question, conversation: conversation))
    }
}

private struct SessionQuestions: ViewModifier {
    @Binding var question: SessionQuestion?
    let conversation: Conversation
    @State private var newName = ""

    private var isNaming: Binding<Bool> { shown { if case .rename = $0 { true } else { false } } }
    private var isDeleting: Binding<Bool> { shown { if case .delete = $0 { true } else { false } } }

    private func shown(_ matches: @escaping (SessionQuestion) -> Bool) -> Binding<Bool> {
        Binding { question.map(matches) ?? false } set: { if !$0 { question = nil } }
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: question) { _, question in if case .rename(_, let title) = question { newName = title } }
            .alert("Oturumun adı", isPresented: isNaming, presenting: question) { question in
                TextField("Ad", text: $newName)
                Button("Vazgeç", role: .cancel) {}
                Button("Kaydet") {
                    let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
                    if case .rename(let place, let old) = question, !name.isEmpty, name != old { conversation.directory.order(.rename(name), place) }
                }
            }
            .alert("Oturum silinsin mi?", isPresented: isDeleting, presenting: question) { question in
                Button("Vazgeç", role: .cancel) {}
                Button("Sil", role: .destructive) {
                    if case .delete(let place, _) = question { conversation.directory.order(.delete, place) }
                }
            } message: { question in
                if case .delete(_, let title) = question { Text("“\(title)” ve alt oturumları bütün cihazlardan silinir. Geri alınamaz.") }
            }
    }
}
