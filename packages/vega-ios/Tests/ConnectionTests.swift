import CryptoKit
import Foundation
import Testing
@testable import Vega

struct RelayCipherTests {
    private static let nonce = Data(repeating: 0x33, count: 16)
    private let host = try! P256.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x11, count: 32))
    private let phone = try! P256.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 0x22, count: 32))

    // Sealed by packages/web/server/lib/relay/e2ee.js with the keys above.
    private let first = Data(base64Encoded: "AWxFv/cAAAAAAAAAARr/YiwH9NtSLi+I3pC3prtVAUsly/Vv")!
    private let second = Data(base64Encoded: "AWxFv/cAAAAAAAAAAjmHfJFgFg8KZjCSM1lQUk9SewC9ZEM=")!
    private let fromPhone = Data(base64Encoded: "AcbfcooAAAAAAAAAAdpHtQc5uxaiDHxgsw0UNA7THVwZAyN3")!

    private func cipher(asHost: Bool = false) throws -> RelayCipher {
        try RelayCipher(own: asHost ? host : phone, host: (asHost ? phone : host).publicKey, nonce: Self.nonce, asHost: asHost)
    }

    @Test func opensWhatTheServerSealed() throws {
        var cipher = try cipher()
        #expect(try cipher.open(first) == Data("merhaba".utf8))
        #expect(try cipher.open(second) == Data("dünya".utf8))
        var hostSide = try self.cipher(asHost: true)
        #expect(try hostSide.open(fromPhone) == Data("telefon".utf8))
    }

    @Test func refusesReplayedAndChangedFrames() throws {
        var cipher = try cipher()
        _ = try cipher.open(second)
        #expect(throws: RelayError.self) { try cipher.open(second) }
        #expect(throws: RelayError.self) { try cipher.open(first) }
        var changed = first
        changed[changed.count - 1] ^= 1
        var fresh = try self.cipher()
        #expect(throws: (any Error).self) { try fresh.open(changed) }
        #expect(try fresh.open(first) == Data("merhaba".utf8))
    }

    @Test func theHostReadsThePhone() throws {
        var (phoneSide, hostSide) = (try cipher(), try cipher(asHost: true))
        for text in ["bir", "iki"] {
            #expect(try hostSide.open(phoneSide.seal(Data(text.utf8))) == Data(text.utf8))
        }
        #expect(throws: RelayError.self) { try phoneSide.seal(Data(count: RelayCipher.maxPlaintext + 1)) }
    }
}

struct TunnelFrameTests {
    @Test func layout() throws {
        let frame = TunnelFrame(.wsText, stream: 258, payload: Data([7, 8]), more: true)
        #expect(frame.encoded == Data([0x88, 0, 0, 1, 2, 7, 8]))
        #expect(try TunnelFrame(decoding: frame.encoded) == frame)
        #expect(throws: RelayError.self) { try TunnelFrame(decoding: Data([1, 0, 0])) }
        #expect(throws: RelayError.self) { try TunnelFrame(decoding: Data([99, 0, 0, 0, 1])) }
    }

    @Test func splitsLongPayloads() {
        let payload = Data((0..<(TunnelFrame.maxPayload + 10)).map { UInt8($0 % 251) })
        let frames = TunnelFrame.split(.httpBody, stream: 1, payload: payload)
        #expect(frames.map(\.more) == [true, false])
        #expect(frames.reduce(Data()) { $0 + $1.payload } == payload)
        #expect(frames.allSatisfy { $0.encoded.count + 5 <= RelayCipher.maxPlaintext })
    }
}

struct PairingCodeTests {
    private static let key = HostKey(P256.KeyAgreement.PrivateKey().publicKey)

    private func link(v: Int = 2, expiresAt: String? = nil, candidates: [[String: Any]]) throws -> String {
        var body: [String: Any] = ["v": v, "pairingId": "p1", "secret": "s1", "label": "Masa", "candidates": candidates]
        body["expiresAt"] = expiresAt
        return "openchamber://connect?p=\(try JSONSerialization.data(withJSONObject: body).base64URL)"
    }

    private var relay: [String: Any] {
        ["type": "relay", "relayUrl": "wss://relay.example/ws", "serverId": "srv",
         "hostEncPubJwk": ["kty": "EC", "crv": "P-256", "x": Self.key.x, "y": Self.key.y]]
    }

    @Test func readsUsableAddresses() throws {
        let code = try #require(PairingCode(link: " \(link(candidates: [["type": "lan", "url": "http://host.local:3000"], relay, ["type": "carrier-pigeon"]]))\n"))
        #expect(code.addresses.count == 2)
        #expect(code.addresses.first == .direct(URL(string: "http://host.local:3000")!))
        #expect(code.label == "Masa")
        let saved = try JSONDecoder().decode([HostAddress].self, from: JSONEncoder().encode(code.addresses))
        #expect(saved == code.addresses)
    }

    @Test func refusesOldForeignAndEmptyCodes() throws {
        let lan: [[String: Any]] = [["type": "lan", "url": "http://host.local:3000"]]
        #expect(try PairingCode(link: link(expiresAt: "2020-01-01T00:00:00.000Z", candidates: lan)) == nil)
        #expect(try PairingCode(link: link(expiresAt: "2999-01-01T00:00:00.000Z", candidates: lan)) != nil)
        #expect(try PairingCode(link: link(v: 1, candidates: lan)) == nil)
        #expect(try PairingCode(link: link(candidates: [["type": "lan", "url": "file:///etc"]])) == nil)
        #expect(PairingCode(link: "https://example.com/?p=abc") == nil)
    }
}

struct TimeoutTests {
    @Test func givesUpOnTime() async {
        let start = ContinuousClock.now
        await #expect(throws: URLError.self) { try await withTimeout(.milliseconds(50)) { try await Task.sleep(for: .seconds(5)) } }
        #expect(ContinuousClock.now - start < .seconds(1))
    }
}
