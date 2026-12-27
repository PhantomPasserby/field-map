import Foundation

/// Positions recorded while the page is asleep, one per line, on disk as they arrive.
/// A line with only a time marks that the app was started again, so the page can show a gap.
final class TrailLog {
    private let file: URL
    private let defaults = UserDefaults.standard
    private(set) var failed = false

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        file = dir.appendingPathComponent("trail.log")
        if !FileManager.default.fileExists(atPath: file.path) { create() }
    }

    /// The id of the trail being recorded. It outlives the app, so recording resumes after a restart.
    var trail: String? {
        get { defaults.string(forKey: "trail") }
        set { defaults.set(newValue, forKey: "trail") }
    }

    private func create() {
        // Readable while the phone is locked, which is when most of the writing happens.
        FileManager.default.createFile(atPath: file.path, contents: nil,
                                       attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    }

    func add(_ values: [Double]) {
        do {
            let h = try FileHandle(forWritingTo: file)
            defer { try? h.close() }
            try h.seekToEnd()
            try h.write(contentsOf: Data((values.map { String($0) }.joined(separator: ",") + "\n").utf8))
            failed = false
        } catch { failed = true }
    }

    private func lines() -> [Substring] {
        ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n")
    }

    /// The oldest positions still waiting. An unreadable line comes back as a restart marker, never as a position.
    func first(_ n: Int) -> [[Any]] {
        lines().prefix(n).map { line in
            let v = line.split(separator: ",").compactMap { Double($0) }
            return v.count == 4 ? v : [v.first ?? 0, NSNull(), NSNull(), NSNull()]
        }
    }

    /// Forgets positions the page has saved.
    func drop(_ n: Int) throws {
        let rest = lines().dropFirst(n).joined(separator: "\n")
        try Data((rest.isEmpty ? "" : rest + "\n").utf8)
            .write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() { create() }
}
