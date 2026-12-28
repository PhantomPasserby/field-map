import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// Shows the map page that ships inside the app, and connects it to the recorder.
struct MapPage: UIViewRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }
    func makeUIView(context: Context) -> WKWebView { context.coordinator.web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    private let recorder = Recorder()
    private(set) var web: WKWebView!

    override init() {
        super.init()
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(PageFiles(), forURLScheme: "fieldmap")
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "fieldmap")
        #if DEBUG
        // The automated test can't use the file picker, so it hands the page a made-up map.
        if ProcessInfo.processInfo.environment["FIELDMAP_TEST_MAP"] != nil {
            c.userContentController.addUserScript(WKUserScript(source: """
            indexedDB.databases().then(async d => { if (d.length > 1) return; const b = await (await fetch('test-map.bin')).blob(), t = new DataTransfer();
            t.items.add(new File([b], 'test-map.bin')); const f = document.getElementById('file'); f.files = t.files; f.dispatchEvent(new Event('change')); });
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        #endif
        web = WKWebView(frame: .zero, configuration: c)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.isScrollEnabled = false
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.11, green: 0.07, blue: 0.06, alpha: 1)
        #if DEBUG
        web.isInspectable = true
        #endif
        recorder.onFix = { [weak self] l in
            self?.call("fix", ["lon": l.coordinate.longitude, "lat": l.coordinate.latitude, "acc": l.horizontalAccuracy, "t": l.timestamp.timeIntervalSince1970 * 1000])
        }
        recorder.onFail = { [weak self] code in self?.call("fail", code) }
        recorder.onHeading = { [weak self] h in self?.call("heading", h) }
        load()
    }

    private func load() { web.load(URLRequest(url: URL(string: "fieldmap://app/index.html")!)) }

    /// Nothing is sent while the app is in the background. The page catches up from the log when it returns.
    private func call(_ name: String, _ value: Any) {
        guard UIApplication.shared.applicationState != .background else { return }
        web.callAsyncJavaScript("window.fieldmapNative && fieldmapNative[name](value)", arguments: ["name": name, "value": value], in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) async -> (Any?, String?) {
        guard m.frameInfo.isMainFrame, let d = m.body as? [String: Any], let what = d["what"] as? String else { return (nil, "Unknown message") }
        switch what {
        case "watch": recorder.watch(true)
        case "unwatch": recorder.watch(false)
        case "compass": recorder.compass()
        case "record": recorder.record((d["on"] as? Bool) == true ? d["id"] as? String : nil)
        case "log": return (recorder.log.first(500), nil)
        case "drop":
            do { try recorder.log.drop(d["count"] as? Int ?? 0) } catch { return (nil, error.localizedDescription) }
        case "areas":
            guard let key = d["key"] as? String else { return (nil, "Unknown message") }
            guard let text = d["text"] as? String else { return (recorder.alerts.has(key), nil) }
            do { try recorder.alerts.setAreas(key, text) } catch { return (nil, error.localizedDescription) }
        case "rules": return (recorder.alerts.setRules(d["text"] as? String ?? ""), nil)
        case "sound": return (recorder.alerts.play("This is how the no-go alert sounds."), nil)
        case "mirror":
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            do { try Data((d["text"] as? String ?? "").utf8).write(to: docs.appendingPathComponent("My finds.geojson"), options: .atomic) } catch { return (nil, error.localizedDescription) }
        case "photo":
            guard let file = photo(d["id"]), let data = Data(base64Encoded: d["data"] as? String ?? "") else { return (nil, "The photo could not be saved.") }
            do {
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: file, options: .atomic)
            } catch { return (nil, error.localizedDescription) }
        case "unphoto":
            if let file = photo(d["id"]) { try? FileManager.default.removeItem(at: file) }
        case "share":
            let photos = (d["photos"] as? [Any] ?? []).compactMap { photo($0) }.filter { FileManager.default.fileExists(atPath: $0.path) }
            return (await share(d["name"] as? String ?? "finds.geojson", d["text"] as? String ?? "", photos), nil)
        default: return (nil, "Unknown message")
        }
        return (true, nil)
    }

    /// Where a photo is kept in the app's Files folder. Ids are letters, digits and dashes only.
    private func photo(_ id: Any?) -> URL? {
        guard let id = id as? String, id.range(of: "^[A-Za-z0-9-]{8,80}$", options: .regularExpression) != nil else { return nil }
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Photos/\(id).jpg")
    }

    private func share(_ name: String, _ text: String, _ photos: [URL]) async -> Bool {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent((name as NSString).lastPathComponent)
        guard (try? Data(text.utf8).write(to: file, options: .atomic)) != nil, let top = web.window?.rootViewController else { return false }
        let sheet = UIActivityViewController(activityItems: [file] + photos, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = web
        sheet.popoverPresentationController?.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.maxY - 80, width: 1, height: 1)
        return await withCheckedContinuation { done in
            sheet.completionWithItemsHandler = { _, ok, _, _ in done.resume(returning: ok) }
            top.present(sheet, animated: true)
        }
    }

    // Links to sources open in Safari.
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url, u.scheme == "https" { UIApplication.shared.open(u) }
        return nil
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        a.request.url?.scheme == "fieldmap" || a.request.url?.scheme == "blob" ? .allow : .cancel
    }

    // iOS can close the page to free memory. The recorder is separate, so the trail carries on.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { load() }
}

/// Serves the page's files from inside the app, so it needs no signal.
final class PageFiles: NSObject, WKURLSchemeHandler {
    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!, name = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        var file = Bundle.main.bundleURL.appendingPathComponent("web").appendingPathComponent(name)
        #if DEBUG
        if name == "test-map.bin", let p = ProcessInfo.processInfo.environment["FIELDMAP_TEST_MAP"] { file = URL(fileURLWithPath: p) }
        #endif
        guard !name.contains(".."), let data = try? Data(contentsOf: file) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!)
            task.didFinish()
            return
        }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": type, "Content-Length": String(data.count)])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}
}
