import SwiftUI

/// Whether notices may reach this phone, and which events send one while the app is closed.
struct NoticeSections: View {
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
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section("Bildirimler") {
            permission
            if let problem = notices.problem {
                Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
            }
        }
        if conversation.notices != nil {
            Section { ForEach(Self.events, content: toggle) } footer: {
                Text("Tek bir oturumu susturmak için listede sola kaydır.")
            }
            .disabled(!conversation.isOnline)
            Section { toggle(Self.atComputer) }.disabled(!conversation.isOnline)
        }
    }

    /// iOS asks only once; after that the choice is made in the iPhone's own settings.
    @ViewBuilder private var permission: some View {
        switch notices.access {
        case nil: EmptyView()
        case .notAsked:
            Button("Bildirimlere izin ver", systemImage: "bell.badge") { Task { await notices.ask() } }
        case .denied:
            Label("Bildirim izni kapalı, hiçbiri gelmez.", systemImage: "bell.slash").foregroundStyle(.orange)
            Button("iPhone ayarlarında aç", action: openPhoneSettings)
        case .allowed:
            Label("Bildirim izni açık", systemImage: "bell")
            Button("iPhone ayarlarında değiştir", action: openPhoneSettings)
        }
    }

    private func openPhoneSettings() {
        if let settings = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(settings) }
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
