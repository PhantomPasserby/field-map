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
        XCTAssertTrue(page.staticTexts["Recording your trail"].waitForExistence(timeout: 20), "It is not recording")
        shot("recording")

        XCUIDevice.shared.press(.home)
        sleep(5)
        XCTAssertNotEqual(app.state, .runningForeground, "The app did not go to the background")
        sleep(100)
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
        page.buttons["Stop recording"].doubleTap() // the second tap has to come within 4 seconds, and this machine is slow
        sleep(4)
        shot("stopped")
        XCTAssertFalse(page.staticTexts["Recording your trail"].exists)
    }

    @MainActor
    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
