import AVFoundation
import Capacitor
import Foundation
import LocalAuthentication
import os

// Vega's call mode (packages/ui/src/lib/nativeVega.ts): the call audio session and the
// device-owner check before a critical approval. Registered in BridgeViewController.capacitorDidLoad.
@objc(VegaPlugin)
public class VegaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VegaPlugin"
    public let jsName = "Vega"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startCallAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopCallAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
    ]
    private let log = Logger(subsystem: "com.agft.openchamber", category: "VegaAudio")
    private var observers: [NSObjectProtocol] = []
    private var callActive = false

    override public func load() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                self?.handleInterruption(note)
            },
            center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, self.callActive else { return }
                let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType.rawValue)
                self.log.info("route \(outputs.joined(separator: ","), privacy: .public)")
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                self?.logLifecycle("background")
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                self?.logLifecycle("foreground")
            },
        ]
    }

    // voiceChat turns on the hardware echo canceller, so Vega's voice from the speaker
    // does not come back through the microphone. The `audio` background mode in Info.plist
    // only keeps the app running while this session is active.
    @objc func startCallAudio(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try session.setActive(true)
            callActive = true
            log.info("call audio started")
            call.resolve()
        } catch {
            log.error("call audio failed: \(error.localizedDescription, privacy: .public)")
            call.reject("Could not start the call audio session", nil, error)
        }
    }

    @objc func stopCallAudio(_ call: CAPPluginCall) {
        callActive = false
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            log.error("call audio stop failed: \(error.localizedDescription, privacy: .public)")
        }
        log.info("call audio stopped")
        call.resolve()
    }

    /// Resolves `status`: `confirmed`, `denied`, or `unavailable` when the device has no
    /// passcode, Face ID or Touch ID to ask with (the page then confirms on screen).
    @objc func authenticate(_ call: CAPPluginCall) {
        let reason = call.getString("reason") ?? "Approve Vega's request"
        // Straight to evaluatePolicy: canEvaluatePolicy reports false transiently, which would skip Face ID.
        LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
            if success {
                call.resolve(["status": "confirmed"])
            } else if (error as? LAError)?.code == .passcodeNotSet {
                call.resolve(["status": "unavailable"])
            } else {
                call.resolve(["status": "denied"])
            }
        }
    }

    // A phone call or Siri takes the audio session away; once it ends, the call resumes.
    private func handleInterruption(_ note: Notification) {
        guard callActive,
              let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        log.info("interruption \(type == .began ? "began" : "ended", privacy: .public)")
        guard type == .ended else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            log.error("call audio resume failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func logLifecycle(_ phase: String) {
        let session = AVAudioSession.sharedInstance()
        log.info("\(phase, privacy: .public) call=\(self.callActive) category=\(session.category.rawValue, privacy: .public) mode=\(session.mode.rawValue, privacy: .public)")
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
    }
}
