import XCTest

/// Walks a simulated route with the app in the background, then closed, then open again.
final class TrailTests: XCTestCase {
    @MainActor
    func testTrailCarriesOnInBackground() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["FIELDMAP_TEST_MAP"] = ProcessInfo.processInfo.environment["FIELDMAP_TEST_MAP"]
        app.launch()
        let page = app.webViews.firstMatch
        let locate = page.buttons["Show my location"]
        XCTAssertTrue(locate.waitForExistence(timeout: 90), "The map did not open")
        locate.tap()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 10) { allow.tap() }
        sleep(5)
        shot("located")
        page.buttons["Record my trail"].tap()
        let start = page.buttons["Start recording"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        let notify = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if notify.waitForExistence(timeout: 10) { notify.tap() }
        XCTAssertTrue(page.staticTexts["Recording your trail"].waitForExistence(timeout: 20), "It is not recording")
        shot("recording")

        XCUIDevice.shared.press(.home)
        if !left(app, within: 20) {
            // The home press is sometimes lost on a busy machine. Opening another app always takes ours off the screen.
            shot("home-press-lost")
            XCUIApplication(bundleIdentifier: "com.apple.Preferences").activate()
        }
        XCTAssertTrue(left(app, within: 40), "The app did not go to the background")
        shot("gone-to-background")
        sleep(100)
        print("STATE after 100 s in the background: \(app.state.rawValue)") // 2 suspended, 3 background, 4 on screen
        XCTAssertNotEqual(app.state, .runningForeground, "The app did not stay in the background")
        XCTAssertNotEqual(app.state, .notRunning, "iOS closed the app while it was recording")
        shot("home-screen")
        app.activate()
        XCTAssertTrue(page.staticTexts["Recording your trail"].waitForExistence(timeout: 20))
        sleep(4)
        shot("back-from-background")

        app.terminate()
        sleep(40)
        app.launch()
        XCTAssertTrue(page.staticTexts["Recording your trail"].waitForExistence(timeout: 60), "It did not resume after being closed")
        sleep(10)
        shot("reopened")
        // Two separate taps within 4 seconds. The button's name changes after the first, so tap the spot on the screen.
        let button = page.buttons["Stop recording"].frame
        let stop = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: button.midX, dy: button.midY))
        stop.tap()
        stop.tap()
        sleep(4)
        shot("stopped")
        XCTAssertFalse(page.staticTexts["Recording your trail"].exists)
    }

    @MainActor
    private func left(_ app: XCUIApplication, within seconds: Int) -> Bool {
        for _ in 0..<seconds {
            if app.state != .runningForeground { return true }
            sleep(1)
        }
        return false
    }

    @MainActor
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
