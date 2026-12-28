import SwiftUI

/// What is set once: the machines, the notices and the pairing.
struct SettingsSheet: View {
    let conversation: Conversation
    let onUnpair: () -> Void
    @State private var asksToUnpair = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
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
                if conversation.notices != nil {
                    Section { NavigationLink("Bildirimler") { NoticesForm(conversation: conversation) } }
                }
                Section {
                    Button("Eşleştirmeyi kaldır", role: .destructive) { asksToUnpair = true }
                } footer: {
                    Text("Bağlı bilgisayar: \(conversation.connection.host.label)")
                }
            }
            .navigationTitle("Ayarlar ve makineler")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
        }
        .confirmationDialog("Bu bilgisayarın eşleştirmesi kaldırılsın mı?", isPresented: $asksToUnpair, titleVisibility: .visible) {
            Button("Eşleştirmeyi kaldır", role: .destructive, action: onUnpair)
        } message: {
            Text("Yeniden bağlanmak için bilgisayardaki kodu okutman gerekir.")
        }
    }
}
