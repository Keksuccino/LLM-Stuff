import Darwin
import Foundation

/// Starts a program that outlives the helper and whoever started it: in a session of its own, its input and output on
/// /dev/null and no other file of the helper's open. The mod reads the helper's output until every holder closes it, so a
/// copy left holding it would hold the mod's tool call open for as long as that copy runs.
enum DetachedLaunch {

    static func start(_ path: String, arguments: [String]) -> Bool {
        var attributes: posix_spawnattr_t?
        guard posix_spawnattr_init(&attributes) == 0 else {
            return false
        }
        defer { posix_spawnattr_destroy(&attributes) }
        guard posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0 else {
            return false
        }
        var files: posix_spawn_file_actions_t?
        guard posix_spawn_file_actions_init(&files) == 0 else {
            return false
        }
        defer { posix_spawn_file_actions_destroy(&files) }
        for descriptor: Int32 in 0...2 {
            guard posix_spawn_file_actions_addopen(&files, descriptor, "/dev/null", descriptor == 0 ? O_RDONLY : O_WRONLY, 0) == 0 else {
                return false
            }
        }
        let argv = cStrings([path] + arguments)
        let environment = cStrings(ProcessInfo.processInfo.environment.map { "\($0.key)=\($0.value)" })
        defer {
            argv.forEach { free($0) }
            environment.forEach { free($0) }
        }
        var pid: pid_t = 0

        return posix_spawn(&pid, path, &files, &attributes, argv + [nil], environment + [nil]) == 0
    }

    private static func cStrings(_ strings: [String]) -> [UnsafeMutablePointer<CChar>?] {
        strings.map { strdup($0) }
    }

}
