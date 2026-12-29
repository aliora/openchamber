import Observation
import UIKit
import UserNotifications

/// The notices the paired computer sends: this phone's address for them, their buttons and where a tap leads.
@MainActor @Observable
final class PhoneNotices: NSObject {
    typealias Post = (HostRequest) async throws -> HostResponse

    private enum Action: String {
        case open, deny, reply
    }

    enum Access {
        case notAsked, denied, allowed
    }

    static let shared = PhoneNotices()

    /// Kept until the app is ready to go there, also when the tap started it.
    var tapped: SealedNotice.Target?
    /// Counts the videos announced while the app is on the screen.
    private(set) var reviewsArrived = 0
    /// Why no notice reaches this phone.
    private(set) var problem: String?
    /// Nothing until iOS has told it.
    private(set) var access: Access?

    @ObservationIgnored private var post: Post?
    @ObservationIgnored private var registeredToken: String?

    /// The delegate has to be there before the app has finished starting.
    func start() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([
            category(.permission, [
                UNNotificationAction(identifier: Action.open.rawValue, title: "Aç ve onayla", options: .foreground),
                UNNotificationAction(identifier: Action.deny.rawValue, title: "Reddet", options: [.destructive, .authenticationRequired]),
            ]),
            category(.question, [
                UNTextInputNotificationAction(
                    identifier: Action.reply.rawValue, title: "Yanıtla", options: .authenticationRequired,
                    textInputButtonTitle: "Gönder", textInputPlaceholder: "Cevabın"
                ),
                UNNotificationAction(identifier: Action.open.rawValue, title: "Aç", options: .foreground),
            ]),
        ])
    }

    private func category(_ buttons: SealedNotice.Buttons, _ actions: [UNNotificationAction]) -> UNNotificationCategory {
        UNNotificationCategory(identifier: buttons.rawValue, actions: actions, intentIdentifiers: [])
    }

    // MARK: - This phone's address

    /// iOS puts the question to the owner only the first time; later this reads what was chosen.
    func ask() async {
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus == .notDetermined {
            access = .notAsked
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
        let wasClosed = access == .denied || access == .notAsked
        access = switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: .notAsked
        case .denied: .denied
        default: .allowed
        }
        if wasClosed, access == .allowed, post != nil { UIApplication.shared.registerForRemoteNotifications() }
    }

    /// Tells the computer where to send.
    func register(through post: @escaping Post) async {
        await ask()
        self.post = post
        if access == .allowed { UIApplication.shared.registerForRemoteNotifications() }
    }

    func received(_ deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard let post else { return }
        Task {
            do {
                let response = try await post(Self.registration(of: token, key: PushKeyStore.loadOrMake()))
                guard response.status == 200 else { throw URLError(.badServerResponse) }
                (registeredToken, problem) = (token, nil)
            } catch {
                problem = "Bu telefon bilgisayara kaydedilemedi. Bağlantı yenilenince tekrar denenir."
            }
        }
    }

    func registrationFailed() { problem = "Apple bu telefona bildirim adresi vermedi." }

    /// The computer is asked to forget this phone. If it does not hear that, Apple refuses what it still sends.
    func forget() async {
        let (token, post) = (registeredToken, post)
        (registeredToken, self.post, tapped, problem) = (nil, nil, nil, nil)
        PushKeyStore.forget()
        UIApplication.shared.unregisterForRemoteNotifications()
        if let token, let post { _ = try? await post(Self.request("DELETE", ["token": token])) }
    }

    static func registration(of token: String, key: Data) throws -> HostRequest {
        try request("POST", [
            "token": token, "platform": "ios", "environment": ApnsEnvironment.current, "pushKey": key.base64EncodedString(), "app": "vega",
        ])
    }

    private static func request(_ method: String, _ body: [String: String]) throws -> HostRequest {
        HostRequest(method: method, path: "/api/push/apns-token", headers: ["Content-Type": "application/json"], body: try JSONEncoder().encode(body))
    }
}

extension PhoneNotices: @preconcurrency UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let notice = SealedNotice(notification.request.content.userInfo, key: PushKeyStore.load())
        if notice?.data.kind == "review" { reviewsArrived += 1 }
        return [.banner, .sound, .list]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let userInfo = response.notification.request.content.userInfo
        guard let target = SealedNotice(userInfo, key: PushKeyStore.load())?.data else { return done() }
        let answer: NoticeReply.Answer? = switch Action(rawValue: response.actionIdentifier) {
        case .deny: .deny
        case .reply: .words((response as? UNTextInputNotificationResponse)?.userText ?? "")
        case .open, nil: nil
        }
        guard let answer else {
            tapped = target
            return done()
        }
        Task {
            if let problem = await NoticeCourier.deliver(answer, to: target) { await tellUndelivered(problem, userInfo) }
            done()
        }
    }

    /// It opens the same session as the notice whose answer was lost.
    private func tellUndelivered(_ problem: String, _ userInfo: [AnyHashable: Any]) async {
        let content = UNMutableNotificationContent()
        content.title = "Cevap gitmedi"
        content.body = problem
        content.sound = .default
        content.userInfo = userInfo
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}

/// Which of Apple's two services knows this build's address: a build signed for development has its own.
private enum ApnsEnvironment {
    static var current: String {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        // The profile is XML inside a binary envelope, which only Latin-1 reads whole. A build from the store has none.
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url), let profile = String(data: data, encoding: .isoLatin1) else { return "production" }
        let development = #"<key>aps-environment</key>\s*<string>development</string>"#
        return profile.range(of: development, options: .regularExpression) == nil ? "production" : "sandbox"
        #endif
    }
}
