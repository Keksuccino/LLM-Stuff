import NotifierCore
import os
import UserNotifications

/// The helper's calls to macOS's notification center. Each reads what it needs into plain values on the spot, so nothing
/// the notification center hands back crosses to the main actor.
enum NotificationCenterClient {

    /// The key of the clicked app's bundle identifier in a notification's user info.
    static let activateKey = "activate"

    /// Shows a notice, asking macOS for permission first when it was never asked.
    static func show(_ notice: Notice, permissionWaitSeconds: Double) async -> PostOutcome {
        let center = UNUserNotificationCenter.current()
        var settings = await permission()
        if settings.status == .notDetermined {
            guard let isGranted = await requestPermission(waitingSeconds: permissionWaitSeconds) else {
                return .notShown(.noAnswer)
            }
            guard isGranted else {
                return .notShown(.notAllowed)
            }
            settings = await permission()
        }
        guard settings.status == .authorized || settings.status == .provisional else {
            return .notShown(.notAllowed)
        }
        let content = UNMutableNotificationContent()
        content.title = notice.title
        if let subtitle = notice.subtitle {
            content.subtitle = subtitle
        }
        content.body = notice.message
        content.sound = notice.isSilent ? nil : .default
        if let bundleId = notice.activateBundleId {
            content.userInfo = [activateKey: bundleId]
        }
        do {
            try await center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
        } catch {
            return .notShown(.failed, detail: error.localizedDescription)
        }

        return .shown(alertStyle: alertStyle(settings.style))
    }

    private static func permission() async -> (status: UNAuthorizationStatus, style: UNAlertStyle) {
        let settings = await UNUserNotificationCenter.current().notificationSettings()

        return (settings.authorizationStatus, settings.alertStyle)
    }

    /// Asks macOS whether the helper may notify: true or false once the user answered, nil when they did not in time.
    private static func requestPermission(waitingSeconds: Double) async -> Bool? {
        await withCheckedContinuation { continuation in
            // Whichever comes first, the answer or the deadline, resumes the wait; the other finds it taken.
            let isResumed = OSAllocatedUnfairLock(initialState: false)
            let resume: @Sendable (Bool?) -> Void = { answer in
                let isFirst = isResumed.withLock { taken in
                    defer { taken = true }

                    return !taken
                }
                if isFirst {
                    continuation.resume(returning: answer)
                }
            }
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { isGranted, _ in
                resume(isGranted)
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + waitingSeconds) {
                resume(nil)
            }
        }
    }

    private static func alertStyle(_ style: UNAlertStyle) -> PostOutcome.AlertStyle {
        switch style {
        case .alert:
            return .alert
        case .banner:
            return .banner
        default:
            return .none
        }
    }

}

/// Hands the bundle identifier a clicked notification carries to the app, and lets the helper's notifications show while
/// it runs: a running app's own notifications are kept off the screen unless its delegate says to show them.
final class ClickHandler: NSObject, UNUserNotificationCenterDelegate {

    private let onClick: @Sendable (String?) -> Void

    init(onClick: @escaping @Sendable (String?) -> Void) {
        self.onClick = onClick
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        onClick(response.notification.request.content.userInfo[NotificationCenterClient.activateKey] as? String)
        completionHandler()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

}
