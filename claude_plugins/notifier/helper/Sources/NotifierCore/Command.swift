/// One notification to show.
public struct Notice: Equatable, Sendable {

    /// Names it in Notification Center, so the helper can take it away again.
    public var id: String
    public var title: String
    public var subtitle: String?
    public var message: String
    public var isSilent: Bool
    /// How long it stays before the helper takes it away; nil keeps it until the user closes it.
    public var lifetimeSeconds: Double?
    /// The app a click on it brings to the front, by bundle identifier.
    public var activateBundleId: String?

    public init(id: String, title: String, subtitle: String? = nil, message: String, isSilent: Bool = false, lifetimeSeconds: Double? = nil, activateBundleId: String? = nil) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.message = message
        self.isSilent = isSilent
        self.lifetimeSeconds = lifetimeSeconds
        self.activateBundleId = activateBundleId
    }

}

/// What the helper was started to do.
public enum Command: Equatable, Sendable {

    /// `post`: shows a notification and answers with one `PostOutcome` line.
    case post(Notice)
    /// `expire`: the detached copy `post` leaves behind for a notice with a lifetime, which takes it away once the time is up.
    case expire(id: String, afterSeconds: Double)
    /// No command: macOS started the app for a click on one of its notifications.
    case handleClick

}

public enum ArgumentError: Error, Equatable, CustomStringConvertible {

    case unknownCommand(String)
    case unknownOption(String)
    case missingValue(String)
    case missingOption(String)
    case invalidSeconds(String)

    public var description: String {
        switch self {
        case .unknownCommand(let name):
            return "unknown command \(name)"
        case .unknownOption(let name):
            return "unknown option \(name)"
        case .missingValue(let name):
            return "\(name) needs a value"
        case .missingOption(let name):
            return "\(name) is missing"
        case .invalidSeconds(let value):
            return "\(value) is not a number of seconds above 0"
        }
    }

}

/// Reads the helper's arguments. No arguments at all is how macOS starts it for a click on a notification.
public func parseCommand(_ arguments: [String]) throws(ArgumentError) -> Command {
    // LaunchServices can hand an app it starts a process serial number argument of its own.
    let meaningful = arguments.filter { !$0.hasPrefix("-psn_") }
    guard let name = meaningful.first else {
        return .handleClick
    }
    let rest = Array(meaningful.dropFirst())
    switch name {
    case "post":
        let options = try OptionReader(rest, values: ["--id", "--title", "--subtitle", "--message", "--lifetime", "--activate"], flags: ["--silent"])
        let notice = Notice(id: try options.required("--id"), title: try options.required("--title"), subtitle: options.value("--subtitle"), message: try options.required("--message"), isSilent: options.flag("--silent"), lifetimeSeconds: try options.seconds("--lifetime"), activateBundleId: options.value("--activate"))

        return .post(notice)
    case "expire":
        let options = try OptionReader(rest, values: ["--id", "--after"], flags: [])
        guard let after = try options.seconds("--after") else {
            throw .missingOption("--after")
        }

        return .expire(id: try options.required("--id"), afterSeconds: after)
    default:
        throw .unknownCommand(name)
    }
}

/// `--name value` options and `--name` flags, each allowed one by name; an empty value counts as not given.
private struct OptionReader {

    private var values: [String: String] = [:]
    private var flags: Set<String> = []

    init(_ arguments: [String], values allowedValues: Set<String>, flags allowedFlags: Set<String>) throws(ArgumentError) {
        var index = 0
        while index < arguments.count {
            let argument = arguments[index]
            if allowedFlags.contains(argument) {
                flags.insert(argument)
                index += 1
                continue
            }
            guard allowedValues.contains(argument) else {
                throw .unknownOption(argument)
            }
            guard index + 1 < arguments.count else {
                throw .missingValue(argument)
            }
            values[argument] = arguments[index + 1]
            index += 2
        }
    }

    func value(_ name: String) -> String? {
        guard let value = values[name], !value.isEmpty else {
            return nil
        }

        return value
    }

    func required(_ name: String) throws(ArgumentError) -> String {
        guard let value = value(name) else {
            throw .missingOption(name)
        }

        return value
    }

    func flag(_ name: String) -> Bool {
        flags.contains(name)
    }

    func seconds(_ name: String) throws(ArgumentError) -> Double? {
        guard let text = value(name) else {
            return nil
        }
        guard let seconds = Double(text), seconds.isFinite, seconds > 0 else {
            throw .invalidSeconds(text)
        }

        return seconds
    }

}
