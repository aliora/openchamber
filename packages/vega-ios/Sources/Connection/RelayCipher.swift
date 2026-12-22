import CryptoKit
import Foundation

enum RelayError: Error {
    case brokenFrame
    case tooLarge
    case untrustedFrame
    case closed(code: Int)
}

/// The two one-way channels between this phone and the host. The relay in between sees only sealed frames.
/// Normative twin: packages/ui/src/lib/relay/crypto.ts.
struct RelayCipher {
    static let maxPlaintext = 65_536
    private static let version: UInt8 = 1
    private static let info = Data("openchamber-relay-v1".utf8)

    private let sendKey: SymmetricKey
    private let receiveKey: SymmetricKey
    private let prefix: Data
    private var sent: UInt64 = 0
    private var received: UInt64 = 0

    init(own: P256.KeyAgreement.PrivateKey, host: P256.KeyAgreement.PublicKey, nonce: Data, asHost: Bool = false) throws {
        let secret = try own.sharedSecretFromKeyAgreement(with: host)
        let keys = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: nonce, sharedInfo: Self.info, outputByteCount: 64)
            .withUnsafeBytes { Data($0) }
        let (toHost, toClient) = (SymmetricKey(data: keys.prefix(32)), SymmetricKey(data: keys.suffix(32)))
        sendKey = asHost ? toClient : toHost
        receiveKey = asHost ? toHost : toClient
        prefix = Data((0..<4).map { _ in UInt8.random(in: .min ... .max) })
    }

    mutating func seal(_ plaintext: Data) throws -> Data {
        guard plaintext.count <= Self.maxPlaintext else { throw RelayError.tooLarge }
        sent += 1
        let iv = prefix + sent.bigEndianData
        let box = try AES.GCM.seal(plaintext, using: sendKey, nonce: AES.GCM.Nonce(data: iv))
        return Data([Self.version]) + iv + box.ciphertext + box.tag
    }

    mutating func open(_ frame: Data) throws -> Data {
        let frame = Data(frame)
        guard frame.count >= 29, frame[0] == Self.version else { throw RelayError.brokenFrame }
        let counter = frame[5..<13].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        guard counter > received else { throw RelayError.untrustedFrame }
        let plaintext = try AES.GCM.open(AES.GCM.SealedBox(combined: frame.dropFirst()), using: receiveKey)
        received = counter
        return plaintext
    }
}

extension FixedWidthInteger {
    var bigEndianData: Data { withUnsafeBytes(of: bigEndian) { Data($0) } }
}
