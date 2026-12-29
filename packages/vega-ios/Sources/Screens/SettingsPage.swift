import SwiftUI

/// The page of the last tab: the notices, the machines and the pairing.
struct SettingsPage: View {
    let conversation: Conversation
    let onMenu: () -> Void
    let onUnpair: () -> Void
    @State private var asksToUnpair = false

    var body: some View {
        Form {
            NoticeSections(conversation: conversation)
            Section("Makineler") {
                ForEach(conversation.machines) { machine in
                    let isReachable = machine.online && conversation.isOnline
                    LabeledContent {
                        Text(machine.roots.count, format: .number)
                    } label: {
                        Label {
                            Text(machine.label)
                            Text(isReachable ? "Bağlı" : machine.staleness).font(.subheadline).foregroundStyle(Color.quiet)
                        } icon: {
                            MachineMark(machine.machine, size: 22).foregroundStyle(Color.primary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            if let note = conversation.voiceNote, conversation.isOnline {
                Section("Ses") { Text(note) }
            }
            Section {
                Button("Eşleştirmeyi kaldır", role: .destructive) { asksToUnpair = true }
            } footer: {
                Text("Bağlı bilgisayar: \(conversation.connection.host.label)")
            }
        }
        .fadesUnderWave(conversation)
        .background(Color(.systemGroupedBackground))
        .safeAreaBar(edge: .top, spacing: 0) { header }
        .confirmationDialog("Bu bilgisayarın eşleştirmesi kaldırılsın mı?", isPresented: $asksToUnpair, titleVisibility: .visible) {
            Button("Eşleştirmeyi kaldır", role: .destructive, action: onUnpair)
        } message: {
            Text("Yeniden bağlanmak için bilgisayardaki kodu okutman gerekir.")
        }
    }

    private var header: some View {
        HStack(spacing: 0) {
            MenuButton(action: onMenu)
            Text("Ayarlar").font(.title.bold()).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
    }
}
