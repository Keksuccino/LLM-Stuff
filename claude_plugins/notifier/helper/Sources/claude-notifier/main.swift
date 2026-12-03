import AppKit
import NotifierCore

let command: Command
do {
    command = try parseCommand(Array(CommandLine.arguments.dropFirst()))
} catch {
    writeLine(PostOutcome.notShown(.failed, detail: error.description).jsonLine())
    exit(2)
}

// The Info.plist's LSUIElement keeps the helper out of the Dock and the menu bar: it only ever shows notifications.
let application = NSApplication.shared
// NSApplication holds its delegate weakly: this constant keeps it alive for the app's whole run.
let notifier = NotifierApp(command: command)
application.delegate = notifier
application.run()
