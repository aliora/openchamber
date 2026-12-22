import Capacitor
import SwiftUI
import UIKit
import WebKit

/// Opens the native Vega call over the web view (packages/ui/src/lib/nativeVegaScreen.ts). The page hands
/// over the broker endpoint it resolved; in relay mode it carries the frames itself (`bridgeSend`, `deliver`,
/// `bridgeStatus`). Events: `closed`, `show`, `needsEndpoint`, `bridgeControl`, `bridgeSend`.
/// Registered in BridgeViewController.capacitorDidLoad.
@objc(VegaNativePlugin)
public class VegaNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VegaNativePlugin"
    public let jsName = "VegaNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEndpoint", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deliver", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bridgeStatus", returnType: CAPPluginReturnPromise),
    ]

    private var model: VegaCallModel?
    private var directTransport: VegaDirectTransport?
    private var bridgeTransport: VegaBridgeTransport?
    private weak var screen: UIViewController?

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            guard model == nil else {
                call.resolve()
                return
            }
            guard let presenter = bridge?.viewController else {
                call.reject("No view to present Vega on")
                return
            }
            let transport: VegaTransport
            if call.getString("transport") == "bridge" {
                let bridged = VegaBridgeTransport { [weak self] event, data in self?.notifyListeners(event, data: data) }
                bridgeTransport = bridged
                transport = bridged
            } else {
                guard let endpoint = endpoint(from: call) else {
                    call.reject("A broker URL is required")
                    return
                }
                let direct = VegaDirectTransport(endpoint: endpoint)
                direct.onNeedsEndpoint = { [weak self] in
                    self?.notifyListeners("needsEndpoint", data: [:])
                    self?.refreshCookie()
                }
                directTransport = direct
                refreshCookie()
                transport = direct
            }
            let model = VegaCallModel(
                transport: transport,
                audio: VegaAudioEngine(),
                clientId: call.getString("clientId") ?? UUID().uuidString,
                hostLabel: call.getString("hostLabel") ?? "",
                mediaBase: call.getString("mediaBase").flatMap(URL.init(string:)),
                urlToken: call.getString("urlToken"),
                pageTemplates: pageTemplates(from: call),
                onShow: { [weak self] request in
                    self?.notifyListeners("show", data: ["jobId": request.jobId, "sessionId": request.sessionId, "hostId": request.hostId])
                },
                onEnd: { [weak self] in self?.finish() }
            )
            self.model = model
            let controller = UIHostingController(rootView: VegaScreen(model: model))
            // Over, not instead of, the web view: a page detached from the window is suspended, and it still
            // renews the endpoint and, in relay mode, carries every frame.
            controller.modalPresentationStyle = .overFullScreen
            controller.isModalInPresentation = true
            screen = controller
            presenter.present(controller, animated: true) {
                model.start()
                call.resolve()
            }
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            model?.end()
            call.resolve()
        }
    }

    @objc func setEndpoint(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            if let endpoint = endpoint(from: call) { directTransport?.endpoint = endpoint }
            if let urlToken = call.getString("urlToken") { model?.urlToken = urlToken }
            call.resolve()
        }
    }

    @objc func deliver(_ call: CAPPluginCall) {
        let text = call.getString("text")
        let audio = call.getString("audio")
        DispatchQueue.main.async { [self] in
            bridgeTransport?.deliver(text: text, audio: audio)
            call.resolve()
        }
    }

    @objc func bridgeStatus(_ call: CAPPluginCall) {
        let open = call.getString("status") == "open"
        DispatchQueue.main.async { [self] in
            bridgeTransport?.bridgeStatus(open: open)
            call.resolve()
        }
    }

    private func refreshCookie() {
        guard let direct = directTransport,
              let store = bridge?.webView?.configuration.websiteDataStore.httpCookieStore,
              var components = URLComponents(url: direct.endpoint.url, resolvingAgainstBaseURL: false) else { return }
        components.scheme = components.scheme == "wss" ? "https" : "http"
        guard let url = components.url else { return }
        store.getAllCookies { cookies in
            let header = HTTPCookie.requestHeaderFields(with: vegaCookies(cookies, for: url))["Cookie"]
            DispatchQueue.main.async { direct.cookie = header }
        }
    }

    private func endpoint(from call: CAPPluginCall) -> VegaEndpoint? {
        guard let raw = call.getString("url"), let url = URL(string: raw) else { return nil }
        var headers: [String: String] = [:]
        for (name, value) in call.getObject("headers") ?? [:] {
            if let value = value as? String { headers[name] = value }
        }
        return VegaEndpoint(url: url, headers: headers)
    }

    private func pageTemplates(from call: CAPPluginCall) -> VegaPageTemplates? {
        guard let templates = call.getObject("pageTemplates"),
              let light = templates["light"] as? String, let dark = templates["dark"] as? String else { return nil }
        return VegaPageTemplates(light: light, dark: dark)
    }

    private func finish() {
        screen?.dismiss(animated: true)
        screen = nil
        model = nil
        directTransport = nil
        bridgeTransport = nil
        notifyListeners("closed", data: [:])
    }
}
