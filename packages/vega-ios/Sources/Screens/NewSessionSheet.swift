import SwiftUI

/// Everything a new session starts with on one sheet, the first message included.
struct NewSessionSheet: View {
    @Bindable var start: NewSession
    let conversation: Conversation
    @State private var choosing: ChoiceKind?
    @State private var isPickingProject = false
    @FocusState private var isWriting: Bool
    @Environment(\.dismiss) private var dismiss

    private var offers: SessionOffers { conversation.offers }
    private var host: SessionHost? { conversation.machines.first { $0.id == start.hostId } }
    private var isReachable: Bool { conversation.isOnline && host?.online == true }
    private var account: SessionAccounts.Account? {
        offers.accounts(start.hostId, engine: start.setup.engine)?.first { $0.id == start.setup.account?.id }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    machine
                    row("Proje", start.project?.label, isLoading: start.projects == nil, id: "new-project") { isPickingProject = true }
                    if start.canBeSeparate {
                        Toggle(isOn: $start.isSeparate) {
                            Text("Ayrı çalışma kopyası")
                            Text("Projedeki dosyalar değişmez, iş kendi dalında yapılır.")
                        }
                        .accessibilityIdentifier("new-separate")
                    }
                }
                Section {
                    row("Model", offers.options[start.hostId]?.model(start.setup.model)?.name, isLoading: offers.options[start.hostId] == nil, id: "new-model") { choosing = .model }
                    if start.hasEfforts { row("Düşünme", start.setup.effort?.label ?? "Varsayılan", id: "new-effort") { choosing = .effort } }
                    if start.setup.engine != nil {
                        row("İzin", start.setup.mode?.label, isWarning: start.setup.mode?.isRisky == true, id: "new-mode") { choosing = .mode }
                        if start.hasAccounts {
                            row("Hesap", start.setup.account?.label, detail: account?.isSignedIn == false ? "Oturum açmamış" : nil, id: "new-account") { choosing = .account }
                        }
                    }
                }
                if let problem = start.listProblem, isReachable {
                    Section {
                        Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                        Button("Yeniden dene", action: start.ask)
                    }
                    .font(.subheadline)
                }
            }
            .disabled(start.isCreating)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { message }
            .navigationTitle("Yeni oturum")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
            .navigationDestination(isPresented: $isPickingProject) {
                ProjectList(projects: start.projects ?? [], chosen: start.project) { start.choose(project: $0) }
            }
        }
        .sheet(item: $choosing) { kind in
            ChoiceSheet(kind: kind, setup: start.setup, offers: offers) { choice in Task { await start.choose(choice) } }
        }
        .onChange(of: start.problem) { _, problem in if let problem { AccessibilityNotification.Announcement(problem).post() } }
    }

    private var machine: some View {
        Menu {
            ForEach(conversation.machines) { host in
                // A toggle has its check mark beside the picture.
                Toggle(isOn: Binding { host.id == start.hostId } set: { if $0 { start.choose(host: host.id) } }) {
                    Label { Text(host.label) } icon: { host.machine.menuImage }
                    if !host.online { Text("Ulaşılamıyor") }
                }
                .disabled(!host.online)
            }
        } label: {
            line("Makine", host?.label, machine: host?.machine, detail: isReachable ? nil : "Ulaşılamıyor", symbol: "chevron.up.chevron.down")
        }
        .tint(.primary)
        .accessibilityLabel("Makine: \(host?.label ?? "Seç")")
        .accessibilityIdentifier("new-machine")
    }

    private func row(_ title: String, _ value: String?, detail: String? = nil, isLoading: Bool = false, isWarning: Bool = false, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { line(title, value, detail: detail, isLoading: isLoading, isWarning: isWarning, symbol: "chevron.right") }
            .tint(.primary)
            .disabled(isLoading)
            .accessibilityLabel([title, value ?? (isLoading ? "yükleniyor" : "Seç")].joined(separator: ": "))
            .accessibilityValue(detail ?? "")
            .accessibilityIdentifier(id)
    }

    private func line(_ title: String, _ value: String?, machine: SessionMachine? = nil, detail: String? = nil, isLoading: Bool = false, isWarning: Bool = false, symbol: String) -> some View {
        HStack(spacing: 8) {
            // Large text puts the value under its name.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    Text(title).fixedSize()
                    Spacer(minLength: 8)
                    if let machine { MachineMark(machine, size: 18).foregroundStyle(.secondary) }
                    worth(value, detail, isLoading, isWarning, alignment: .trailing).fixedSize()
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    HStack(spacing: 8) {
                        if let machine { MachineMark(machine, size: 18).foregroundStyle(.secondary) }
                        worth(value, detail, isLoading, isWarning, alignment: .leading)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Image(systemName: symbol).font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .contentShape(.rect)
    }

    @ViewBuilder private func worth(_ value: String?, _ detail: String?, _ isLoading: Bool, _ isWarning: Bool, alignment: HorizontalAlignment) -> some View {
        if value == nil, isLoading, isReachable, start.listProblem == nil {
            ProgressView()
        } else {
            VStack(alignment: alignment, spacing: 0) {
                Text(value ?? "Seç").foregroundStyle(isWarning ? Color.orange : .secondary).lineLimit(1)
                if let detail { Text(detail).font(.caption).foregroundStyle(.orange) }
            }
        }
    }

    private var message: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = start.problem {
                Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange).padding(.horizontal, 12).accessibilityIdentifier("new-problem")
            }
            VStack(alignment: .leading, spacing: 2) {
                if !start.files.isEmpty { AttachmentStrip(outbox: start.files) }
                HStack(alignment: .bottom, spacing: 4) {
                    if conversation.canSendFiles {
                        AttachMenu(conversation: conversation, outbox: start.files, onText: { start.text += $0 }) {
                            Image(systemName: "plus").font(.title3.weight(.medium)).foregroundStyle(Color.primary).frame(width: 44, height: 44).contentShape(.circle)
                        }
                    }
                    TextField("İlk mesaj", text: $start.text, axis: .vertical)
                        .lineLimit(1...5)
                        .focused($isWriting)
                        .padding(.leading, conversation.canSendFiles ? 0 : 12)
                        .padding(.vertical, 11)
                        .accessibilityIdentifier("new-message")
                }
            }
            .padding(8)
            .glassEffect(.regular, in: .rect(cornerRadius: 30))
            Button {
                isWriting = false
                Task { await start.create() }
            } label: {
                HStack(spacing: 8) {
                    if start.isCreating { ProgressView() }
                    Text(start.isCreating ? "Oluşturuluyor" : "Oluştur").fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.glassProminent)
            .disabled(!start.isReady || !isReachable)
            .accessibilityIdentifier("new-create")
        }
        .disabled(start.isCreating)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}

private struct ProjectList: View {
    let projects: [SessionPlaces.Project]
    let chosen: SessionPlaces.Project?
    let onPick: (SessionPlaces.Project) -> Void
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss

    private var shown: [SessionPlaces.Project] { projects.filter { search.isEmpty || $0.label.searchable.contains(search.searchable) } }

    var body: some View {
        List(shown, id: \.path) { project in
            Button {
                dismiss()
                if project != chosen { onPick(project) }
            } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(project.label)
                        Text(project.path).font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                    }
                    Spacer(minLength: 0)
                    if project == chosen { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.accentColor) }
                }
                .contentShape(.rect)
            }
            .tint(.primary)
            .accessibilityAddTraits(project == chosen ? .isSelected : [])
        }
        .overlay {
            if projects.isEmpty { ContentUnavailableView("Proje yok", systemImage: "folder", description: Text("Önce o makinede OpenChamber'a bir proje ekle.")) }
            else if shown.isEmpty { ContentUnavailableView.search(text: search) }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Proje ara")
        .navigationTitle("Proje")
        .navigationBarTitleDisplayMode(.inline)
    }
}
