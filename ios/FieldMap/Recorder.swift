import CoreLocation
import UIKit

/// Gets the position and keeps a trail going while the phone is locked.
@MainActor
final class Recorder: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var session: CLBackgroundActivitySession?
    private var last: CLLocation?
    let log = TrailLog()
    let alerts = Alerts()
    private var watching = false
    var onFix: ((CLLocation) -> Void)?
    var onFail: ((Int) -> Void)?
    var onHeading: ((Double) -> Void)?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
        manager.activityType = .otherNavigation
        manager.pausesLocationUpdatesAutomatically = false
        if log.trail != nil {
            log.add([Date().timeIntervalSince1970 * 1000])
            update()
        }
    }

    var recording: Bool { log.trail != nil }

    func watch(_ on: Bool) {
        watching = on
        if on {
            switch manager.authorizationStatus {
            case .notDetermined: manager.requestWhenInUseAuthorization()
            case .denied, .restricted: onFail?(1)
            default: break
            }
            // Hand over the latest position at once. After that, positions come as the phone moves.
            if let l = manager.location, Date().timeIntervalSince(l.timestamp) < 10 { onFix?(l) }
        }
        update()
    }

    func record(_ id: String?) {
        if id != nil && log.trail == id {
            alerts.allow()
            return update()
        }
        log.trail = id
        log.clear()
        last = nil
        if id != nil { alerts.start() }
        update()
    }

    func compass() { manager.startUpdatingHeading() }

    private func update() {
        let allowed = [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus)
        guard allowed, recording || watching else {
            manager.stopUpdatingLocation()
            endBackground()
            return
        }
        if recording {
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
            if session == nil { session = CLBackgroundActivitySession() }
        } else {
            endBackground()
        }
        manager.startUpdatingLocation()
    }

    private func endBackground() {
        manager.allowsBackgroundLocationUpdates = false
        session?.invalidate()
        session = nil
    }

    // MARK: Core Location

    nonisolated func locationManager(_ m: CLLocationManager, didUpdateLocations all: [CLLocation]) {
        MainActor.assumeIsolated {
            for l in all where l.horizontalAccuracy >= 0 {
                if recording { note(l); alerts.step(l) }
            }
            if let l = all.last, l.horizontalAccuracy >= 0 { onFix?(l) }
        }
    }

    /// Logs a position when the phone has moved, and every 10 seconds when it has not, so that a real gap can be told from standing still.
    private func note(_ l: CLLocation) {
        if let p = last {
            let dt = l.timestamp.timeIntervalSince(p.timestamp)
            if dt <= 0 || (dt < 10 && l.distance(from: p) < 5) { return }
        } else if Date().timeIntervalSince(l.timestamp) > 15 { return }
        last = l
        log.add([(l.timestamp.timeIntervalSince1970 * 1000).rounded(), l.coordinate.longitude, l.coordinate.latitude, l.horizontalAccuracy.rounded(.up)])
    }

    nonisolated func locationManager(_ m: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated { onFail?((error as? CLError)?.code == .denied ? 1 : 2) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        MainActor.assumeIsolated {
            if watching, [.denied, .restricted].contains(m.authorizationStatus) { onFail?(1) }
            update()
        }
    }

    nonisolated func locationManager(_ m: CLLocationManager, didUpdateHeading h: CLHeading) {
        MainActor.assumeIsolated {
            let v = h.trueHeading >= 0 ? h.trueHeading : h.magneticHeading
            if h.headingAccuracy >= 0 { onHeading?(v) }
        }
    }
}
