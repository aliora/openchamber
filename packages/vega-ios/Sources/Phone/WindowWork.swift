import MessageUI
import UIKit

/// Windows the owner finishes: the call, the message and the mail go out only when they press the last button.
@MainActor
enum WindowWork {
    static let handlers: [String: PhoneHandler] = ["call.start": call, "message.compose": message, "mail.compose": mail, "app.open": link]

    private static let composer = Composer()

    static func openLink(_ url: URL, elseSay failure: String = "No app on this phone opens this link.") async throws {
        try PhoneAccess.requireFront()
        guard await UIApplication.shared.open(url) else { throw PhoneFailure.failed(failure) }
    }

    /// Digits and a leading plus. Codes with * or # change the line's own settings.
    nonisolated static func dialable(_ number: String) -> String? {
        guard !number.contains(where: { "*#,;".contains($0) }) else { return nil }
        let digits = number.filter { $0.isASCII && $0.isNumber }
        guard digits.count >= 3 else { return nil }
        return (number.trimmingCharacters(in: .whitespaces).hasPrefix("+") ? "+" : "") + digits
    }

    private static func call(_ call: PhoneCall) async throws -> PhonePlan {
        let shown = call.parameters.number ?? ""
        guard let number = dialable(shown), let url = URL(string: "tel:\(number)") else { throw PhoneFailure.invalid("number is not a phone number") }
        return .open(PhoneText("Ara", shown, fields: [("Numara", shown)])) { try await openLink(url, elseSay: "This phone cannot make calls.") }
    }

    private static func message(_ call: PhoneCall) async throws -> PhonePlan {
        let to = call.parameters.to ?? []
        return .open(PhoneText("Mesaj yaz", to.joined(separator: ", "), fields: [("Kime", to.joined(separator: ", ")), ("Metin", call.parameters.body)])) {
            guard MFMessageComposeViewController.canSendText() else { throw PhoneFailure.failed("This phone cannot send messages.") }
            let sheet = MFMessageComposeViewController()
            sheet.recipients = to
            sheet.body = call.parameters.body
            sheet.messageComposeDelegate = composer
            try show(sheet)
        }
    }

    private static func mail(_ call: PhoneCall) async throws -> PhonePlan {
        let (to, subject, body) = (call.parameters.to ?? [], call.parameters.subject ?? "", call.parameters.body ?? "")
        let ask = PhoneText("Mail yaz", to.joined(separator: ", "), fields: [("Kime", to.joined(separator: ", ")), ("Konu", call.parameters.subject), ("Metin", call.parameters.body)])
        return .open(ask) {
            guard MFMailComposeViewController.canSendMail() else {
                // Apple's Mail has no account, but another mail app may take the link.
                return try await openLink(try mailLink(to: to, subject: subject, body: body), elseSay: "No mail app is set up on this phone.")
            }
            let sheet = MFMailComposeViewController()
            sheet.setToRecipients(to)
            sheet.setSubject(subject)
            sheet.setMessageBody(body, isHTML: false)
            sheet.mailComposeDelegate = composer
            try show(sheet)
        }
    }

    nonisolated static func mailLink(to: [String], subject: String, body: String) throws -> URL {
        let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~@"))
        func escaped(_ text: String) -> String { text.addingPercentEncoding(withAllowedCharacters: safe) ?? "" }
        guard let url = URL(string: "mailto:\(to.map(escaped).joined(separator: ","))?subject=\(escaped(subject))&body=\(escaped(body))")
        else { throw PhoneFailure.invalid("to is not a mail address") }
        return url
    }

    private static func link(_ call: PhoneCall) async throws -> PhonePlan {
        let text = call.parameters.url ?? ""
        guard let url = URL(string: text) else { throw PhoneFailure.invalid("url is not a link") }
        return .open(PhoneText("Bağlantıyı aç", text, fields: [("Bağlantı", text)])) { try await openLink(url) }
    }

    private static func show(_ sheet: UIViewController) throws {
        try PhoneAccess.requireFront()
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard var top = scenes.compactMap(\.keyWindow?.rootViewController).first else { throw PhoneFailure.background }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        guard !(top is UINavigationController) else { throw PhoneFailure.failed("Another message is open on the phone. The user has to finish it first.") }
        top.present(sheet, animated: true)
    }

    private final class Composer: NSObject, @preconcurrency MFMessageComposeViewControllerDelegate, @preconcurrency MFMailComposeViewControllerDelegate {
        @MainActor func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
            controller.dismiss(animated: true)
        }

        @MainActor func mailComposeController(_ controller: MFMailComposeViewController, didFinishWith result: MFMailComposeResult, error: Error?) {
            controller.dismiss(animated: true)
        }
    }
}
