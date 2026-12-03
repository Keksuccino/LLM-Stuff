import NotifierCore
import Testing

struct CommandTests {

    @Test func readsAPostWithEveryOption() throws {
        let command = try parseCommand(["post", "--id", "n1", "--title", "Claude", "--subtitle", "Alice", "--message", "Build done", "--silent", "--lifetime", "10", "--activate", "com.example.app"])

        #expect(command == .post(Notice(id: "n1", title: "Claude", subtitle: "Alice", message: "Build done", isSilent: true, lifetimeSeconds: 10, activateBundleId: "com.example.app")))
    }

    @Test func aPostWithoutLifetimeStaysAndAnEmptyValueCountsAsNotGiven() throws {
        let command = try parseCommand(["post", "--id", "n1", "--title", "Claude", "--subtitle", "", "--message", "Hi"])

        #expect(command == .post(Notice(id: "n1", title: "Claude", subtitle: nil, message: "Hi", isSilent: false, lifetimeSeconds: nil, activateBundleId: nil)))
    }

    @Test func readsAnExpiry() throws {
        #expect(try parseCommand(["expire", "--id", "n1", "--after", "2.5"]) == .expire(id: "n1", afterSeconds: 2.5))
    }

    @Test func noArgumentsOrOnlyAProcessSerialNumberIsAClick() throws {
        #expect(try parseCommand([]) == .handleClick)
        #expect(try parseCommand(["-psn_0_12345"]) == .handleClick)
    }

    @Test func refusesWhatItCannotRead() {
        #expect(throws: ArgumentError.unknownCommand("show")) { try parseCommand(["show"]) }
        #expect(throws: ArgumentError.unknownOption("--color")) { try parseCommand(["post", "--color", "red"]) }
        #expect(throws: ArgumentError.missingValue("--id")) { try parseCommand(["post", "--id"]) }
        #expect(throws: ArgumentError.missingOption("--message")) { try parseCommand(["post", "--id", "n1", "--title", "Claude"]) }
        #expect(throws: ArgumentError.invalidSeconds("0")) { try parseCommand(["post", "--id", "n1", "--title", "T", "--message", "M", "--lifetime", "0"]) }
        #expect(throws: ArgumentError.invalidSeconds("soon")) { try parseCommand(["expire", "--id", "n1", "--after", "soon"]) }
        #expect(throws: ArgumentError.missingOption("--after")) { try parseCommand(["expire", "--id", "n1"]) }
    }

}

struct PostOutcomeTests {

    @Test func writesOneLineTheModReads() {
        #expect(PostOutcome.shown(alertStyle: .alert).jsonLine() == #"{"alertStyle":"alert","isShown":true}"#)
        #expect(PostOutcome.notShown(.notAllowed).jsonLine() == #"{"isShown":false,"reason":"not-allowed"}"#)
        #expect(PostOutcome.notShown(.failed, detail: "a/b").jsonLine() == #"{"detail":"a/b","isShown":false,"reason":"failed"}"#)
    }

}
