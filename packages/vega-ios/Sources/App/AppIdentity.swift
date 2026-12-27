import UIKit

enum AppIdentity {
    /// The name of the app's logs and Keychain items, and what the host knows it by, also in the share menu. It is not the
    /// bundle's: TestFlight carries Vega as `com.agft.openchamber`, and a phone paired before that keeps its pairing.
    static let name = "com.agft.vega"
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"

    /// What the owner may call this phone when several are connected. Only the kind of device: iOS keeps its name to itself.
    @MainActor static var deviceName: String { UIDevice.current.name }

    /// Names this installation to the host. The old app has its own, so pairing here leaves its access alone.
    static let deviceId: String = {
        let key = "deviceId"
        if let known = UserDefaults.standard.string(forKey: key) { return known }
        let fresh = "vega:\(UUID().uuidString.lowercased())"
        UserDefaults.standard.set(fresh, forKey: key)
        return fresh
    }()
}
