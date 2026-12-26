import UserNotifications

/// Opens the sealed words before the notice is shown. What cannot be opened keeps the general sentence it came with.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let notice = SealedNotice(request.content.userInfo, key: PushKeyStore.load()),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return contentHandler(request.content) }
        content.title = notice.title
        content.body = notice.body
        content.categoryIdentifier = notice.buttons?.rawValue ?? ""
        contentHandler(content)
    }
}
