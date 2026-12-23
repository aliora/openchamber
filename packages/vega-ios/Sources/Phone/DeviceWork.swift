import Network
import UIKit
import UserNotifications

@MainActor
enum DeviceWork {
    static let handlers: [String: PhoneHandler] = ["device.status": status, "clipboard.read": read, "clipboard.write": write, "notify.at": notify]

    /// Without it a notification that comes while the app is open is never seen.
    private static let banners = Banners()
    private static let mostRead = 10_000

    private static func status(_ call: PhoneCall) async throws -> PhonePlan {
        .read {
            let device = UIDevice.current
            device.isBatteryMonitoringEnabled = true
            defer { device.isBatteryMonitoringEnabled = false }
            var data: [String: Any] = [
                "timeZone": TimeZone.current.identifier, "network": await network(), "system": "iOS \(device.systemVersion)",
                "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
            ]
            if device.batteryLevel >= 0 {
                data["battery"] = Int((device.batteryLevel * 100).rounded())
                data["charging"] = [.charging, .full].contains(device.batteryState)
            }
            return data
        }
    }

    private static func network() async -> String {
        for await path in NWPathMonitor() {
            guard path.status == .satisfied else { return "none" }
            return path.usesInterfaceType(.wifi) ? "wifi" : path.usesInterfaceType(.cellular) ? "cellular" : "other"
        }
        return "unknown"
    }

    private static func read(_ call: PhoneCall) async throws -> PhonePlan {
        .read {
            try PhoneAccess.requireFront()
            guard UIPasteboard.general.hasStrings else { return ["text": NSNull(), "note": "There is no text on the clipboard."] }
            // The system asks the owner here.
            guard let text = UIPasteboard.general.string else { throw PhoneFailure.failed("The user did not allow reading the clipboard.") }
            return ["text": String(text.prefix(mostRead)), "cut": text.count > mostRead]
        }
    }

    private static func write(_ call: PhoneCall) async throws -> PhonePlan {
        try PhoneAccess.requireFront()
        let text = call.parameters.text ?? ""
        let start = String(text.prefix(120))
        // What was there before cannot be put back: reading it would ask the owner each time.
        return PhonePlan(ask: PhoneText("Panoya kopyala", start, fields: [("Metin", start)])) {
            UIPasteboard.general.string = text
            return .init(card: PhoneText("Panoya kopyalandı", start))
        }
    }

    private static func notify(_ call: PhoneCall) async throws -> PhonePlan {
        let fires = try call.parameters.start.map { try PhoneTime($0).date } ?? call.issued.addingTimeInterval((call.parameters.minutes ?? 0) * 60)
        guard fires > .now else { throw PhoneFailure.failed("That time has already passed.") }
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus == .notDetermined {
            try PhoneAccess.requireFront()
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
        guard await center.notificationSettings().authorizationStatus != .denied else { throw PhoneAccess.denied("Bildirim") }
        let title = call.parameters.title ?? "Vega"
        let detail = "\(title) · \(PhoneTime.words(fires))"
        return PhonePlan(ask: PhoneText("Bildirim kur", detail, fields: [("Bildirim", title), ("Metin", call.parameters.body), ("Zaman", PhoneTime.words(fires))])) {
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = call.parameters.body ?? ""
            content.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, fires.timeIntervalSinceNow), repeats: false)
            try await center.add(UNNotificationRequest(identifier: call.id, content: content, trigger: trigger))
            return .init(card: PhoneText("Bildirim kuruldu", detail), undo: .cancelNotification(id: call.id), data: ["id": call.id, "at": PhoneTime.text(fires)])
        }
    }

    /// The delegate has to be there before the app has finished starting.
    static func showBannersInApp() {
        UNUserNotificationCenter.current().delegate = banners
    }

    static func cancelNotification(_ id: String) async throws {
        let center = UNUserNotificationCenter.current()
        guard await center.pendingNotificationRequests().contains(where: { $0.identifier == id }) else { throw PhoneFailure.failed("The notification was already shown.") }
        center.removePendingNotificationRequests(withIdentifiers: [id])
    }

    private final class Banners: NSObject, UNUserNotificationCenterDelegate {
        func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
            [.banner, .sound, .list]
        }
    }
}
