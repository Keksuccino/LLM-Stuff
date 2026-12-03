import AppKit
import NotifierCore
import UserNotifications

/// Runs one command, then quits. While it runs it also answers clicks on the helper's notifications: macOS hands a click to
/// the helper's running copy when there is one, and starts the helper without arguments for it when there is none.
@MainActor
final class NotifierApp: NSObject, NSApplicationDelegate {

    /// How long a copy macOS started for a click waits for that click to arrive.
    private static let clickWaitSeconds = 10.0
    /// How long `post` waits for the user to answer macOS's question whether the helper may notify.
    private static let permissionWaitSeconds = 60.0
    /// How long a copy that took a notification away waits before quitting, so macOS has the request before the process ends.
    private static let removalSettleSeconds = 1.0

    private let command: Command
    private lazy var clicks = ClickHandler { [weak self] bundleId in
        Task { @MainActor in self?.bringBack(bundleId) }
    }

    init(command: Command) {
        self.command = command
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Set before launching ends: a click that made macOS start the helper is handed over as launching ends.
        UNUserNotificationCenter.current().delegate = clicks
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        switch command {
        case .post(let notice):
            Task { await post(notice) }
        case .expire(let id, let seconds):
            Task { await expire(id, after: seconds) }
        case .handleClick:
            Task {
                try? await Task.sleep(for: .seconds(Self.clickWaitSeconds))
                NSApp.terminate(nil)
            }
        }
    }

    private func post(_ notice: Notice) async {
        let outcome = await NotificationCenterClient.show(notice, permissionWaitSeconds: Self.permissionWaitSeconds)
        if outcome.isShown, let lifetime = notice.lifetimeSeconds, let executable = Bundle.main.executablePath {
            // A copy of its own takes it away later, so the caller gets its answer now and a reload of the caller can't stop it.
            if !DetachedLaunch.start(executable, arguments: ["expire", "--id", notice.id, "--after", String(lifetime)]) {
                writeLine(PostOutcome.shown(alertStyle: outcome.alertStyle ?? .alert, detail: "It stays until closed: the helper could not start the copy that takes it away.").jsonLine())
                NSApp.terminate(nil)

                return
            }
        }
        writeLine(outcome.jsonLine())
        NSApp.terminate(nil)
    }

    private func expire(_ id: String, after seconds: Double) async {
        try? await Task.sleep(for: .seconds(seconds))
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
        try? await Task.sleep(for: .seconds(Self.removalSettleSeconds))
        NSApp.terminate(nil)
    }

    /// Brings the app named in a clicked notification to the front. A copy started for the click, or one waiting to take a
    /// notification away, then quits: macOS has already taken the clicked notification away. `post` quits on its own.
    private func bringBack(_ bundleId: String?) {
        let isQuitting: Bool
        if case .post = command {
            isQuitting = false
        } else {
            isQuitting = true
        }
        guard let bundleId, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
            if isQuitting {
                NSApp.terminate(nil)
            }

            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in
            if isQuitting {
                Task { @MainActor in NSApp.terminate(nil) }
            }
        }
    }

}

/// Writes one line to standard output, where the mod reads the helper's answer.
func writeLine(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}
