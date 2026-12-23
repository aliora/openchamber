import SwiftUI

/// What goes on right now: Vega's own work, then the sessions of every machine.
struct SessionsSheet: View {
    let conversation: Conversation
    @State private var isMissingApp = false
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss

    private var work: [WorkCard] { (conversation.chat.cards ?? []).filter { $0.status.isActive || $0.status == .queued } }

    var body: some View {
        NavigationStack {
            List {
                if !work.isEmpty {
                    Section("Vega") {
                        ForEach(work) { SessionLine(title: $0.title, status: $0.status, step: $0.currentStep?.text) }
                    }
                }
                ForEach(conversation.hosts) { host in
                    Section(host.label) { rows(host) }
                }
            }
            .navigationTitle("Oturumlar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
        }
        .presentationDetents([.medium, .large])
        .alert("OpenChamber bu telefonda kurulu değil.", isPresented: $isMissingApp) {}
    }

    @ViewBuilder private func rows(_ host: SessionHost) -> some View {
        if !host.online {
            Label("Bu makineye ulaşılamıyor", systemImage: "wifi.slash").foregroundStyle(.secondary)
        } else if host.sessions.isEmpty {
            Text("Şu an iş yok").foregroundStyle(.secondary)
        } else {
            ForEach(host.tree) { place in
                Button { open(place.row.id) } label: {
                    SessionLine(title: place.row.title, status: place.row.status, step: place.row.step)
                }
                .tint(.primary)
                .padding(.leading, CGFloat(place.depth) * 23)
                .accessibilityHint("Oturumu OpenChamber'da açar")
            }
        }
    }

    private func open(_ sessionId: String) {
        guard let session = URL(string: "openchamber://session/\(sessionId)") else { return }
        openURL(session) { opened in isMissingApp = !opened }
    }
}

private struct SessionLine: View {
    let title: String
    let status: WorkStatus
    let step: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            StatusMark(status: status)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.medium)).lineLimit(2).foregroundStyle(status == .done ? .secondary : .primary)
                Text([status.label, step].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(status == .waiting ? AnyShapeStyle(.orange) : status == .error ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
                    .lineLimit(2)
                    .contentTransition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: step)
        .accessibilityElement(children: .combine)
    }
}
