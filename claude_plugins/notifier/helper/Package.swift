// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ClaudeNotifier",
    platforms: [.macOS(.v14)],
    targets: [
        // What the helper is asked to do and what it answers: plain values, tested without showing anything.
        .target(name: "NotifierCore"),
        // The app itself: talks to macOS's notification center and opens the app a click should bring back.
        .executableTarget(name: "claude-notifier", dependencies: ["NotifierCore"]),
        .testTarget(name: "NotifierCoreTests", dependencies: ["NotifierCore"]),
    ]
)
