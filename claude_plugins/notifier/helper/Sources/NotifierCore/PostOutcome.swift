import Foundation

/// The one line `post` answers with, as JSON, for the mod to read.
public struct PostOutcome: Codable, Equatable, Sendable {

    /// Why a notification was not shown.
    public enum Reason: String, Codable, Sendable {

        /// Notifications for the helper are turned off in System Settings.
        case notAllowed = "not-allowed"
        /// macOS is still asking the user whether the helper may notify.
        case noAnswer = "no-answer"
        /// The arguments were wrong, or macOS refused the notification.
        case failed

    }

    /// How macOS presents the helper's notifications: `alert` stays until closed, `banner` leaves after a few seconds, `none` shows nothing on screen.
    public enum AlertStyle: String, Codable, Sendable {

        case alert
        case banner
        case none

    }

    public var isShown: Bool
    public var alertStyle: AlertStyle?
    public var reason: Reason?
    public var detail: String?

    public static func shown(alertStyle: AlertStyle, detail: String? = nil) -> PostOutcome {
        PostOutcome(isShown: true, alertStyle: alertStyle, reason: nil, detail: detail)
    }

    public static func notShown(_ reason: Reason, detail: String? = nil) -> PostOutcome {
        PostOutcome(isShown: false, alertStyle: nil, reason: reason, detail: detail)
    }

    /// The outcome as one line of JSON, keys sorted, absent values left out.
    public func jsonLine() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(self), let line = String(data: data, encoding: .utf8) else {
            return #"{"isShown":false,"reason":"failed"}"#
        }

        return line
    }

}
