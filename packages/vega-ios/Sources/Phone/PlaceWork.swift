import CoreLocation
import MapKit

@MainActor
enum PlaceWork {
    static let handlers: [String: PhoneHandler] = ["location.now": now, "places.near": near, "route.time": time, "route.open": open]

    private static let mostFound = 6
    private static let nearby = 5_000.0
    private static let wide = 60_000.0

    private static func now(_ call: PhoneCall) async throws -> PhonePlan {
        .read {
            let here = try await Whereabouts().find()
            var data: [String: Any] = [
                "latitude": rounded(here.coordinate.latitude), "longitude": rounded(here.coordinate.longitude), "accuracyMeters": Int(here.horizontalAccuracy),
            ]
            if let address = try? await MKReverseGeocodingRequest(location: here)?.mapItems.first?.address?.fullAddress { data["address"] = address }
            return data
        }
    }

    /// About a metre.
    private static func rounded(_ degrees: Double) -> Double { (degrees * 100_000).rounded() / 100_000 }

    private static func near(_ call: PhoneCall) async throws -> PhonePlan {
        .read {
            let here = try await Whereabouts().find()
            let found = try await search(call.parameters.query ?? "", around: here, within: nearby)
                .map { (item: $0, distance: $0.location.distance(from: here)) }
                .sorted { $0.distance < $1.distance }
            return ["places": found.prefix(mostFound).map { item, distance in
                var row: [String: Any] = ["name": item.name ?? "", "meters": Int(distance)]
                if let address = item.address?.fullAddress { row["address"] = address }
                if let number = item.phoneNumber { row["number"] = number }
                return row
            }]
        }
    }

    private static func time(_ call: PhoneCall) async throws -> PhonePlan {
        .read {
            let here = try await Whereabouts().find()
            let goal = try await resolve(call.parameters.place ?? "", around: here)
            let request = MKDirections.Request()
            request.source = MKMapItem(location: here, address: nil)
            request.destination = goal
            request.transportType = switch call.parameters.by {
            case "walk": .walking
            case "transit": .transit
            default: .automobile
            }
            do {
                let answer = try await MKDirections(request: request).calculateETA()
                var data: [String: Any] = [
                    "to": goal.name ?? "", "minutes": Int((answer.expectedTravelTime / 60).rounded(.up)), "arrival": PhoneTime.text(answer.expectedArrivalDate),
                ]
                if answer.distance > 0 { data["kilometers"] = (answer.distance / 100).rounded() / 10 }
                if let address = goal.address?.fullAddress { data["address"] = address }
                return data
            } catch let error as MKError {
                throw PhoneFailure.failed(error.code == .directionsNotFound ? "Maps found no such route to \(goal.name ?? "there")." : "Maps did not answer. Try once more.")
            }
        }
    }

    private static func open(_ call: PhoneCall) async throws -> PhonePlan {
        let place = call.parameters.place ?? ""
        var link = URLComponents(string: "https://maps.apple.com/")
        let mode = switch call.parameters.by {
        case "walk": "w"
        case "transit": "r"
        default: "d"
        }
        link?.queryItems = [URLQueryItem(name: "daddr", value: place), URLQueryItem(name: "dirflg", value: mode)]
        guard let url = link?.url else { throw PhoneFailure.invalid("place cannot be opened") }
        return .open(PhoneText("Yol tarifi aç", place, fields: [("Nereye", place)])) { try await WindowWork.openLink(url) }
    }

    private static func search(_ query: String, around here: CLLocation?, within meters: Double) async throws -> [MKMapItem] {
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = query
        if let here { request.region = MKCoordinateRegion(center: here.coordinate, latitudinalMeters: meters * 2, longitudinalMeters: meters * 2) }
        do {
            return try await MKLocalSearch(request: request).start().mapItems
        } catch let error as MKError where error.code == .placemarkNotFound {
            return []
        }
    }

    /// The best match, nearest regions first when the phone's place is known.
    static func resolve(_ query: String, around here: CLLocation? = nil) async throws -> MKMapItem {
        guard let first = try await search(query, around: here, within: wide).first else { throw PhoneFailure.failed("Maps knows no place called \(query).") }
        return first
    }
}

/// One reading of the phone's place.
@MainActor
private final class Whereabouts: NSObject, @preconcurrency CLLocationManagerDelegate {
    private static let limit = Duration.seconds(20)

    private let manager = CLLocationManager()
    private var asked: CheckedContinuation<Void, Never>?
    private var reading: CheckedContinuation<CLLocation, Error>?

    func find() async throws -> CLLocation {
        // Without the permission to follow the user, an app gets no place while it is not on the screen.
        try PhoneAccess.requireFront()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation {
                asked = $0
                manager.requestWhenInUseAuthorization()
            }
        }
        guard [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus) else { throw PhoneAccess.denied("Konum") }
        let timeout = Task {
            try await Task.sleep(for: Self.limit)
            finish(.failure(PhoneFailure.failed("The phone could not find its place in time.")))
        }
        defer { timeout.cancel() }
        return try await withCheckedThrowingContinuation {
            reading = $0
            manager.requestLocation()
        }
    }

    private func finish(_ result: Result<CLLocation, Error>) {
        reading?.resume(with: result)
        reading = nil
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        asked?.resume()
        asked = nil
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let last = locations.last { finish(.success(last)) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish(.failure(PhoneFailure.failed("The phone cannot find its place right now.")))
    }
}
