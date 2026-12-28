import SwiftUI

/// Every session: what waits for the user, then each machine under its own heading. `top` stands above them.
struct SessionListView<Top: View>: View {
    let conversation: Conversation
    var search = ""
    var onOpen: () -> Void = {}
    @ViewBuilder let top: () -> Top
    @State private var opened: Set<SessionPlace> = []
    @State private var question: SessionQuestion?
    @State private var elsewhere: String?
    @AppStorage("closedMachines") private var closedMachines = ""

    var body: some View {
        let list = SessionList(conversation.machines, opened: opened, search: search)
        List {
            top()
            if !list.waiting.isEmpty {
                Section {
                    ForEach(list.waiting) { row($0, showsMachine: true) }
                } header: {
                    Text("Seni bekleyen").font(.headline).foregroundStyle(.orange)
                }
            }
            ForEach(list.machines) { machine in
                let isClosed = search.isEmpty && closed.contains(machine.id)
                let isReachable = machine.host.online && conversation.isOnline
                Section {
                    if !isClosed {
                        ForEach(machine.lines) { row($0, showsMachine: false).opacity(isReachable ? 1 : 0.55) }
                        if machine.host.sessions.isEmpty, isReachable { Text("Oturum yok").font(.subheadline).foregroundStyle(.secondary) }
                    }
                } header: {
                    HStack(spacing: 4) {
                        MachineHeading(machine: machine, isReachable: isReachable, isClosed: isClosed) { toggle(machine.id) }
                        if conversation.canStartSessions {
                            Button("\(machine.host.label) makinesinde yeni oturum", systemImage: "plus") {
                                onOpen()
                                conversation.startSession(on: machine.id)
                            }
                            .labelStyle(.iconOnly)
                            .buttonStyle(.plain)
                            .font(.body.weight(.medium))
                            .foregroundStyle(isReachable ? Color.accentColor : .secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(.rect)
                            .disabled(!isReachable)
                            .accessibilityIdentifier("new-session-\(machine.id)")
                        }
                    }
                }
            }
        }
        .listStyle(.plain)
        // Large text under a pinned heading would show through the soft edge.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .environment(\.defaultMinListRowHeight, 48)
        .overlay {
            if list.isEmpty, !search.isEmpty { ContentUnavailableView.search(text: search) }
        }
        .asksAboutSession($question, conversation: conversation)
        .opensInOpenChamber($elsewhere)
        .onAppear(perform: conversation.directory.appeared)
        .onDisappear(perform: conversation.directory.disappeared)
    }

    private var closed: Set<String> { Set(closedMachines.split(separator: "\n").map(String.init)) }

    private func toggle(_ machine: String) {
        withAnimation { closedMachines = closed.symmetricDifference([machine]).sorted().joined(separator: "\n") }
    }

    private func open(_ place: SessionPlace) {
        guard conversation.show(place) else { return elsewhere = place.sessionId }
        onOpen()
    }

    @ViewBuilder private func row(_ line: SessionList.Line, showsMachine: Bool) -> some View {
        let isMuted = conversation.isMuted(line)
        Button { open(line.place) } label: {
            SessionLine(line: line, isMuted: isMuted, isShown: conversation.session?.place == line.place, machine: showsMachine ? line.machine : nil)
        }
        .tint(.primary)
        .padding(.leading, CGFloat(min(line.depth, 3)) * 22)
        .contextMenu { actions(line, isMuted) }
        .swipeActions(allowsFullSwipe: false) {
            if conversation.directory.hasEverySession {
                Button("Arşivle", systemImage: "archivebox") { conversation.directory.order(.archive, line.place) }.tint(.indigo)
            }
            if conversation.canMute { mute(line, isMuted).tint(.gray) }
        }
        if line.finished > 0 {
            let isOpened = opened.contains(line.place)
            Button {
                withAnimation { opened.formSymmetricDifference([line.place]) }
            } label: {
                Label("\(line.finished) bitmiş alt oturum", systemImage: isOpened ? "chevron.down" : "chevron.right").font(.footnote).foregroundStyle(.secondary)
            }
            .padding(.leading, CGFloat(min(line.depth + 1, 3)) * 22)
            .accessibilityValue(isOpened ? "Açık" : "Kapalı")
        }
    }

    @ViewBuilder private func actions(_ line: SessionList.Line, _ isMuted: Bool) -> some View {
        let directory = conversation.directory
        if directory.hasEverySession {
            Button("Yeniden adlandır", systemImage: "pencil") { question = .rename(line.place, line.row.title) }
            if line.row.unread != true, line.row.parentID == nil {
                Button("Okunmadı yap", systemImage: "envelope.badge") { directory.order(.markUnread, line.place) }
            }
        }
        if conversation.canMute { mute(line, isMuted) }
        Button("Vega'ya sor", systemImage: "waveform") {
            conversation.askVega(about: line.row.title)
            onOpen()
        }
        if directory.hasEverySession {
            Button("Arşivle", systemImage: "archivebox") { directory.order(.archive, line.place) }
            Button("Sil", systemImage: "trash", role: .destructive) { question = .delete(line.place, line.row.title) }
        }
    }

    private func mute(_ line: SessionList.Line, _ isMuted: Bool) -> some View {
        Button(isMuted ? "Bildirimleri aç" : "Bildirimleri sustur", systemImage: isMuted ? "bell" : "bell.slash") {
            conversation.mute(line.place, !isMuted)
        }
    }
}

private struct MachineHeading: View {
    let machine: SessionList.Machine
    let isReachable: Bool
    let isClosed: Bool
    let onToggle: () -> Void

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(machine.host.label).font(.headline).foregroundStyle(Color.primary)
                    if !isReachable { Text(machine.host.staleness).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
                Text(machine.count, format: .number).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(.secondary).rotationEffect(.degrees(isClosed ? -90 : 0))
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([machine.host.label, isReachable ? nil : machine.host.staleness].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue("\(machine.count) oturum, \(isClosed ? "kapalı" : "açık")")
        .accessibilityAddTraits([.isHeader, .isButton])
    }
}

/// One session. Every row has the same few lines, which keeps a long list cheap to scroll.
private struct SessionLine: View {
    let line: SessionList.Line
    let isMuted: Bool
    /// It is the session under the menu.
    let isShown: Bool
    let machine: String?

    private var row: SessionRow { line.row }
    private var isUnread: Bool { row.unread == true }

    /// What it does, unless it is simply finished.
    private var doing: String? { row.status == .done ? nil : [row.status.label, row.step].compactMap { $0 }.joined(separator: " · ") }
    private var origin: String { [machine, row.project, row.model].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if row.status == .done {
                Circle().fill(isUnread ? Color.accentColor : .clear).frame(width: 8, height: 8).frame(width: 16)
            } else {
                StatusMark(status: row.status)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(row.title).font(.subheadline.weight(isUnread || isShown ? .semibold : .medium)).lineLimit(1)
                    if isMuted { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(.secondary) }
                    Spacer(minLength: 4)
                    Text(Date(timeIntervalSince1970: row.updatedAt / 1000).listTime).font(.caption).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                }
                if let doing { Text(doing).font(.footnote).foregroundStyle(tint).lineLimit(1) }
                if !origin.isEmpty { Text(origin).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([row.title, doing ?? "Bitti", origin].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityValue([isUnread ? "Okunmadı" : nil, isMuted ? "Susturuldu" : nil].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(isShown ? .isSelected : [])
    }

    private var tint: Color {
        switch row.status {
        case .waiting: .orange
        case .error: .red
        default: .secondary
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
