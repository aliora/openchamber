import SwiftUI

/// What the user is choosing for a session.
enum ChoiceKind: String, Identifiable {
    case model, effort, mode, account

    var id: String { rawValue }
    var title: String {
        switch self {
        case .model: "Model"
        case .effort: "Düşünme"
        case .mode: "İzin"
        case .account: "Hesap"
        }
    }
}

/// One list of what the session's machine offers. The app has no list of its own.
struct ChoiceSheet: View {
    let kind: ChoiceKind
    let setup: SessionSetup
    let offers: SessionOffers
    let onPick: (SessionChoice) -> Void
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss

    private var options: SessionOptions? { offers.options[setup.hostId] }
    private var accounts: [SessionAccounts.Account]? { offers.accounts(setup.hostId, engine: setup.engine) }
    private var problem: String? { kind == .account ? offers.accountsProblem(setup.hostId, engine: setup.engine) : offers.problems[setup.hostId] }
    private var isKnown: Bool { kind == .account ? accounts != nil : options != nil }

    var body: some View {
        NavigationStack {
            List {
                if let problem {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                        Button("Yeniden dene", action: ask)
                    }
                    .font(.subheadline)
                }
                rows
            }
            .overlay { if !isKnown, problem == nil { ProgressView() } }
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
            .searches(kind == .model, $search)
        }
        .presentationDetents(kind == .model ? [.large] : [.medium, .large])
        .onAppear(perform: ask)
    }

    private func ask() {
        if kind != .account { offers.ask(setup.hostId) } else if let engine = setup.engine { offers.askAccounts(setup.hostId, engine: engine) }
    }

    @ViewBuilder private var rows: some View {
        switch kind {
        case .model:
            ForEach(options?.engines?.items ?? []) { engine in
                let models = engine.models.items.filter { search.isEmpty || $0.name.searchable.contains(search.searchable) }
                if !models.isEmpty {
                    Section {
                        ForEach(models, id: \.key) { model in
                            row(model.name, isChosen: model.key == setup.model, isOpen: engine.isUsable) { .model(model) }
                        }
                    } header: {
                        Text(engine.label)
                    } footer: {
                        if let trouble = engine.trouble { Text(trouble) }
                    }
                }
            }
        case .effort:
            let efforts = options?.model(setup.model)?.efforts?.items ?? []
            ForEach(efforts, id: \.id) { effort in row(effort.label, isChosen: effort.id == setup.effort?.id) { .effort(effort) } }
            if isKnown, efforts.isEmpty { Text("Bu modelin düşünme ayarı yok.").foregroundStyle(.secondary) }
        case .mode:
            ForEach(options?.engine(setup.engine)?.modes.items ?? []) { mode in
                row(mode.label, detail: mode.detail, isChosen: mode.id == setup.mode?.id, isRisky: mode.isRisky) { .mode(mode) }
            }
        case .account:
            let signedOut = (accounts ?? []).filter { $0.isSignedIn == false }.map(\.label)
            Section {
                ForEach(accounts ?? []) { account in
                    row(account.label, isChosen: account.id == setup.account?.id, isOpen: account.isSignedIn != false) { .account(Named(id: account.id, label: account.label)) }
                }
            } footer: {
                if !signedOut.isEmpty { Text("Oturum açmamış: \(signedOut.formatted(.list(type: .and))). Önce o makinede giriş yap.") }
            }
            if accounts?.isEmpty == true { Text("Bu makinede ayrı hesap yok.").foregroundStyle(.secondary) }
        }
    }

    private func row(_ title: String, detail: String? = nil, isChosen: Bool, isOpen: Bool = true, isRisky: Bool = false, choice: @escaping () -> SessionChoice) -> some View {
        Button {
            dismiss()
            if !isChosen { onPick(choice()) }
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(isRisky ? Color.orange : .primary).opacity(isOpen ? 1 : 0.5)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
                if isRisky { Image(systemName: "faceid").foregroundStyle(.secondary).accessibilityLabel("Face ID ister") }
                if isChosen { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.accentColor) }
            }
            .frame(minHeight: 32)
            .contentShape(.rect)
        }
        .tint(.primary)
        .disabled(!isOpen)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

private extension View {
    @ViewBuilder func searches(_ isOn: Bool, _ text: Binding<String>) -> some View {
        if isOn { searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Model ara") } else { self }
    }
}

extension SessionOptions.Engine {
    /// One whose state the machine cannot tell may still work.
    var isUsable: Bool { state != "not-installed" && state != "signed-out" }
    var trouble: String? {
        switch state {
        case "not-installed": "\(label) bu makinede kurulu değil."
        case "signed-out": "\(label) bu makinede oturum açmamış."
        default: nil
        }
    }
}

/// The model, how long it thinks and what it may do without asking, each a tap away from its list.
struct ChoiceBar: View {
    let setup: SessionSetup
    let offers: SessionOffers
    var isBusy = false
    let onOpen: (ChoiceKind) -> Void

    private var model: SessionOptions.Model? { offers.options[setup.hostId]?.model(setup.model) }
    private var hasEfforts: Bool { model.map { $0.efforts?.items.isEmpty == false } ?? (setup.effort != nil) }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                chip(.model, model?.name ?? setup.model?.id ?? "Seç", symbol: "cpu")
                if hasEfforts { chip(.effort, setup.effort?.label ?? "Seç", symbol: "brain") }
                chip(.mode, setup.mode?.label ?? "Seç", symbol: setup.mode?.isRisky == true ? "exclamationmark.shield" : "checkmark.shield", isRisky: setup.mode?.isRisky == true)
                if isBusy { ProgressView().controlSize(.small).padding(.horizontal, 4).accessibilityLabel("Değiştiriliyor") }
            }
            .padding(.horizontal, 4)
        }
        .scrollIndicators(.hidden)
        .disabled(isBusy)
    }

    private func chip(_ kind: ChoiceKind, _ value: String, symbol: String, isRisky: Bool = false) -> some View {
        Button { onOpen(kind) } label: {
            Label(value, systemImage: symbol)
                .labelIconToTitleSpacing(4)
                .font(.footnote.weight(.medium))
                .foregroundStyle(isRisky ? Color.orange : .secondary)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(Color.primary.opacity(0.06), in: .capsule)
                // The capsule is lower than a finger needs.
                .padding(.vertical, 6)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(kind.title): \(value)")
        .accessibilityIdentifier("choice-\(kind.rawValue)")
    }
}
