import AVFoundation
import CoreLocation
import JavaScriptCore
import UIKit
import UserNotifications

/// Sounds the alert for no-go ground while a trail records, also when the phone is locked and the page is asleep.
/// What counts as no-go is decided in app-N-nogo.js, the same file the page uses.
@MainActor
final class Alerts: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    private let js = JSContext()!
    private var watcher: JSValue?
    private let file: URL
    private let defaults = UserDefaults.standard
    private var count = 0
    private var on = false
    private let voice = AVSpeechSynthesizer()
    private var tone: AVAudioPlayer?
    private var words = ""

    override init() {
        file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("areas.json")
        super.init()
        voice.delegate = self
        let web = Bundle.main.bundleURL.appendingPathComponent("web")
        let name = (try? FileManager.default.contentsOfDirectory(atPath: web.path))?.first { $0.hasSuffix("-nogo.js") }
        if let name, let source = try? String(contentsOf: web.appendingPathComponent(name), encoding: .utf8) {
            js.evaluateScript(source)
            watcher = js.evaluateScript("NoGo.watcher()")
        }
        // The app can be started again without the page, so it keeps its own copy of the last map and rules.
        if let text = try? String(contentsOf: file, encoding: .utf8) { count = load(text) }
        if let text = defaults.string(forKey: "rules") { _ = setRules(text) }
    }

    private func parse(_ text: String) -> JSValue? {
        js.exception = nil
        guard let v = js.objectForKeyedSubscript("JSON")?.invokeMethod("parse", withArguments: [text]), js.exception == nil, v.isObject else { return nil }
        return v
    }

    private func load(_ text: String) -> Int {
        guard let v = parse(text), let n = watcher?.invokeMethod("setAreas", withArguments: [v]), js.exception == nil, n.isNumber else { return 0 }
        return Int(n.toInt32())
    }

    // MARK: From the page

    func has(_ key: String) -> Bool { count > 0 && defaults.string(forKey: "areasKey") == key }

    func setAreas(_ key: String, _ text: String) throws {
        defaults.removeObject(forKey: "areasKey")
        count = load(text)
        // Readable while the phone is locked.
        try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        defaults.set(key, forKey: "areasKey")
    }

    /// Returns how many areas are being watched, so the page can tell that the alert works.
    func setRules(_ text: String) -> Int {
        guard let v = parse(text) else { return -1 }
        _ = watcher?.invokeMethod("setRules", withArguments: [v])
        guard watcher != nil, js.exception == nil else { return -1 }
        on = v.objectForKeyedSubscript("on")?.toBool() ?? false
        defaults.set(text, forKey: "rules")
        return count
    }

    // MARK: From the recorder

    func start() {
        _ = watcher?.invokeMethod("reset", withArguments: [])
        allow()
    }

    /// Asks once for permission to show the alert on the locked screen too. The sound does not need it.
    func allow() {
        if on { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
    }

    func step(_ l: CLLocation) {
        guard on, abs(l.timestamp.timeIntervalSinceNow) < 15 else { return }
        js.exception = nil
        guard let r = watcher?.invokeMethod("step", withArguments: [l.timestamp.timeIntervalSince1970 * 1000, l.coordinate.longitude, l.coordinate.latitude, l.horizontalAccuracy]),
              r.isObject, let title = r.objectForKeyedSubscript("title")?.toString(), let body = r.objectForKeyedSubscript("body")?.toString(), let say = r.objectForKeyedSubscript("say")?.toString() else { return }
        let played = play(say)
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default // this is what makes a silenced phone vibrate
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "no-go", content: c, trigger: nil))
        #if DEBUG
        // The automated test reads this.
        if ProcessInfo.processInfo.environment["FIELDMAP_TEST_MAP"] != nil {
            let log = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("alerts-test.log")
            let old = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
            let state = UIApplication.shared.applicationState == .background ? "background" : "open"
            try? (old + "\(Int(l.timestamp.timeIntervalSince1970)) \(state) played=\(played) \(l.coordinate.latitude) \(say)\n").write(to: log, atomically: true, encoding: .utf8)
        }
        #endif
    }

    // MARK: Sound

    /// Three beeps, then the words. It uses the media volume and is heard with the phone on silent.
    @discardableResult
    func play(_ say: String) -> Bool {
        words = say
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playback, mode: .default, options: [.duckOthers])
            try s.setActive(true)
            let p = try AVAudioPlayer(data: Self.beeps)
            p.delegate = self
            tone = p
            return p.play()
        } catch {
            return false
        }
    }

    private func speak() {
        voice.stopSpeaking(at: .immediate)
        let u = AVSpeechUtterance(string: words)
        u.voice = AVSpeechSynthesisVoice(language: "en-AU")
        u.volume = 1
        voice.speak(u)
    }

    private func quiet() {
        guard tone?.isPlaying != true, !voice.isSpeaking else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully ok: Bool) { Task { @MainActor in self.speak() } }
    nonisolated func speechSynthesizer(_ v: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { Task { @MainActor in self.quiet() } }

    /// A short WAV file made here: three rising beeps.
    private static let beeps: Data = {
        let rate = 22050
        var pcm = Data()
        for hz in [900.0, 1200.0, 1600.0] {
            let n = rate / 4
            for i in 0..<n {
                let fade = min(1, Double(min(i, n - i)) / 200)
                let v = Int16(sin(2 * .pi * hz * Double(i) / Double(rate)) * fade * 30000)
                withUnsafeBytes(of: v.littleEndian) { pcm.append(contentsOf: $0) }
            }
            pcm.append(Data(count: rate / 10 * 2))
        }
        var d = Data()
        func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: Int) { withUnsafeBytes(of: UInt16(v).littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: "RIFF".utf8); u32(36 + pcm.count); d.append(contentsOf: "WAVEfmt ".utf8)
        u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append(contentsOf: "data".utf8); u32(pcm.count); d.append(pcm)
        return d
    }()
}
