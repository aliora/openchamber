import SwiftUI

/// Which events may reach this phone while the app is closed.
struct NoticesSheet: View {
    private struct Choice: Identifiable {
        let id: String
        let title: String
        let detail: String
    }

    private static let events = [
        Choice(id: "asks", title: "İzin ve soru", detail: "Bir oturum seni bekliyor"),
        Choice(id: "finished", title: "İş bitti", detail: "Sonucun bir cümlesiyle"),
        Choice(id: "failed", title: "Hata", detail: "İş hata verdi ya da yarım kaldı"),
        Choice(id: "undelivered", title: "Gönderilemeyen iş", detail: "Verdiğin iş makinesine ulaşmadı"),
        Choice(id: "accounts", title: "Hesap", detail: "Sınırı doldu ya da girişi bitti"),
        Choice(id: "scheduled", title: "Zamanlanmış iş sonucu", detail: "Bitti ya da hata verdi"),
        Choice(id: "scheduledStarted", title: "Zamanlanmış iş başladı", detail: "Sessiz gelir"),
        Choice(id: "hostOffline", title: "Kopan makine", detail: "5 dakikadan uzun, iş yarımken; sessiz gelir"),
    ]
    private static let atComputer = Choice(id: "atComputer", title: "Bilgisayar başındayken de", detail: "Vega bilgisayarda açıkken de gelsin")

    let conversation: Conversation
    private let notices = PhoneNotices.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            Form {
                if notices.isDenied {
                    Section {
                        Label("Bildirim izni kapalı, hiçbiri gelmez.", systemImage: "bell.slash").foregroundStyle(.orange)
                        Button("iPhone ayarlarını aç") {
                            if let settings = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(settings) }
                        }
                    }
                } else if let problem = notices.problem {
                    Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                }
                Section { ForEach(Self.events, content: toggle) } footer: {
                    Text("Tek bir oturumu susturmak için oturumu açıp zile dokun.")
                }
                Section { toggle(Self.atComputer) }
            }
            .disabled(!conversation.isOnline)
            .navigationTitle("Bildirimler")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Kapat", systemImage: "xmark", role: .close) { dismiss() } }
        }
        .task(id: scenePhase) { await notices.refreshAccess() }
    }

    @ViewBuilder private func toggle(_ choice: Choice) -> some View {
        if let isOn = conversation.notices?.settings[choice.id] {
            Toggle(isOn: Binding { isOn } set: { conversation.setNotice(choice.id, $0) }) {
                Text(choice.title)
                Text(choice.detail)
            }
            .accessibilityIdentifier(choice.id)
        }
    }
}
