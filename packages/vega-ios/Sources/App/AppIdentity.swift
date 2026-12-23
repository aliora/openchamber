import UIKit

enum AppIdentity {
    /// The share menu speaks to the host as the app too.
    static let bundleId = "com.agft.vega"
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"

    /// Names this installation to the host. The old app has its own, so pairing here leaves its access alone.
    static let deviceId: String = {
        let key = "deviceId"
        if let known = UserDefaults.standard.string(forKey: key) { return known }
        let fresh = "vega:\(UUID().uuidString.lowercased())"
        UserDefaults.standard.set(fresh, forKey: key)
        return fresh
    }()
}
