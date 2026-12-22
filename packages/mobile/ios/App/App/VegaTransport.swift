import Foundation
import os

enum VegaConnection {
    case connecting, open, closed
}

/// Where the native screen reaches the broker: the `ws(s)://…/api/vega/ws?oc_url_token=…` URL the page
/// resolved, plus the headers its runtime sends (bearer token, proxy access headers).
struct VegaEndpoint {
    let url: URL
    let headers: [String: String]
}

/// One broker connection kept alive from `start` to `stop`; every callback arrives on the main queue.
protocol VegaTransport: AnyObject {
    var onText: ((String) -> Void)? { get set }
    var onBinary: ((Data) -> Void)? { get set }
    var onConnection: ((VegaConnection) -> Void)? { get set }
    func start()
    func stop()
    /// The app came back to the front: retry now instead of waiting out the back-off.
    func resume()
    @discardableResult func send(text: String) -> Bool
    @discardableResult func send(binary: Data) -> Bool
}

private let reconnectBaseDelay: TimeInterval = 0.5
private let reconnectMaxDelay: TimeInterval = 8
// A socket can die without an error (Wi-Fi to cellular, a sleeping access point); only a missing pong shows it.
private let pingInterval: TimeInterval = 10
private let pongTimeout: TimeInterval = 5

private func reconnectDelay(failures: Int) -> TimeInterval {
    min(reconnectBaseDelay * pow(2, Double(min(failures - 1, 10))), reconnectMaxDelay)
}

/// Talks to the broker directly. A URL token can expire while the phone sleeps, so every retry first asks
/// the page for a fresh endpoint (`onNeedsEndpoint`) and uses whatever has arrived when the delay is up.
final class VegaDirectTransport: NSObject, VegaTransport, URLSessionWebSocketDelegate {
    var onText: ((String) -> Void)?
    var onBinary: ((Data) -> Void)?
    var onConnection: ((VegaConnection) -> Void)?
    var onNeedsEndpoint: (() -> Void)?

    var endpoint: VegaEndpoint
    /// The web view's session cookie for the broker host: unlike the 60 s URL token it outlives a long sleep
    /// while the suspended page cannot hand over a fresh endpoint.
    var cookie: String?
    private lazy var session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    private var task: URLSessionWebSocketTask?
    private var running = false
    private var opened = false
    private var failures = 0
    private var reconnectWork: DispatchWorkItem?
    private let log = Logger(subsystem: "com.agft.openchamber", category: "VegaSocket")

    init(endpoint: VegaEndpoint) {
        self.endpoint = endpoint
    }

    func start() {
        guard !running else { return }
        running = true
        connect()
    }

    func stop() {
        running = false
        reconnectWork?.cancel()
        reconnectWork = nil
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        onConnection?(.closed)
    }

    func resume() {
        guard running, task == nil else { return }
        reconnectWork?.cancel()
        reconnectWork = nil
        failures = 0
        onNeedsEndpoint?()
        connect()
    }

    func send(text: String) -> Bool {
        guard opened, let task else { return false }
        task.send(.string(text)) { [weak self] error in
            if let error { self?.log.error("send failed: \(error.localizedDescription, privacy: .public)") }
        }
        return true
    }

    func send(binary: Data) -> Bool {
        guard opened, let task else { return false }
        task.send(.data(binary)) { _ in }
        return true
    }

    private func connect() {
        onConnection?(.connecting)
        var request = URLRequest(url: endpoint.url)
        // The broker only takes upgrades from the app's own origin (request-security.js).
        request.setValue("capacitor://localhost", forHTTPHeaderField: "Origin")
        for (name, value) in endpoint.headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let cookie, !cookie.isEmpty { request.setValue(cookie, forHTTPHeaderField: "Cookie") }
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 1024 * 1024
        self.task = task
        opened = false
        task.resume()
        receive(on: task)
    }

    private func receive(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, self.task === task else { return }
            switch result {
            case .success(.string(let text)):
                self.onText?(text)
            case .success(.data(let data)):
                self.onBinary?(data)
            case .success:
                break
            case .failure:
                self.dropped(task)
                return
            }
            self.receive(on: task)
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard webSocketTask === task else { return }
        opened = true
        failures = 0
        onConnection?(.open)
        schedulePing(on: webSocketTask)
    }

    private func schedulePing(on task: URLSessionWebSocketTask) {
        DispatchQueue.main.asyncAfter(deadline: .now() + pingInterval) { [weak self] in
            guard let self, self.task === task, self.opened else { return }
            var answered = false
            task.sendPing { error in
                DispatchQueue.main.async {
                    answered = true
                    guard self.task === task else { return }
                    if error == nil {
                        self.schedulePing(on: task)
                        return
                    }
                    self.log.error("ping failed, dropping the socket")
                    task.cancel(with: .goingAway, reason: nil)
                    self.dropped(task)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + pongTimeout) {
                guard !answered, self.task === task else { return }
                self.log.error("no pong, dropping the socket")
                task.cancel(with: .goingAway, reason: nil)
                self.dropped(task)
            }
        }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        dropped(webSocketTask)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let webSocketTask = task as? URLSessionWebSocketTask else { return }
        if let error { log.error("socket ended: \(error.localizedDescription, privacy: .public)") }
        dropped(webSocketTask)
    }

    private func dropped(_ dropped: URLSessionWebSocketTask) {
        guard dropped === task else { return }
        task = nil
        opened = false
        onConnection?(.closed)
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        guard running, reconnectWork == nil else { return }
        failures += 1
        onNeedsEndpoint?()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.reconnectWork = nil
            if self.running { self.connect() }
        }
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + reconnectDelay(failures: failures), execute: work)
    }
}

/// Relay mode: the page owns the end-to-end sealed tunnel, so frames cross the Capacitor bridge
/// (`bridgeSend` out, `deliver` in). The page reports its socket with `bridgeStatus`; retries stay here.
final class VegaBridgeTransport: VegaTransport {
    var onText: ((String) -> Void)?
    var onBinary: ((Data) -> Void)?
    var onConnection: ((VegaConnection) -> Void)?

    private let emit: (_ event: String, _ data: [String: Any]) -> Void
    private var running = false
    private var opened = false
    private var failures = 0
    private var reconnectWork: DispatchWorkItem?

    init(emit: @escaping (_ event: String, _ data: [String: Any]) -> Void) {
        self.emit = emit
    }

    func start() {
        guard !running else { return }
        running = true
        connect()
    }

    func stop() {
        running = false
        opened = false
        reconnectWork?.cancel()
        reconnectWork = nil
        emit("bridgeControl", ["action": "stop"])
        onConnection?(.closed)
    }

    func resume() {
        guard running, !opened, reconnectWork != nil else { return }
        reconnectWork?.cancel()
        reconnectWork = nil
        failures = 0
        connect()
    }

    func send(text: String) -> Bool {
        guard opened else { return false }
        emit("bridgeSend", ["text": text])
        return true
    }

    func send(binary: Data) -> Bool {
        guard opened else { return false }
        emit("bridgeSend", ["audio": binary.base64EncodedString()])
        return true
    }

    func deliver(text: String?, audio: String?) {
        if let text { onText?(text) }
        if let audio, let data = Data(base64Encoded: audio) { onBinary?(data) }
    }

    func bridgeStatus(open: Bool) {
        guard running else { return }
        if open {
            opened = true
            failures = 0
            reconnectWork?.cancel()
            reconnectWork = nil
            onConnection?(.open)
            return
        }
        opened = false
        onConnection?(.closed)
        guard reconnectWork == nil else { return }
        failures += 1
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.reconnectWork = nil
            if self.running { self.connect() }
        }
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + reconnectDelay(failures: failures), execute: work)
    }

    private func connect() {
        onConnection?(.connecting)
        emit("bridgeControl", ["action": "start"])
    }
}
