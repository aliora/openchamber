import Foundation

/// One message inside the encrypted channel: `[type | more flag][stream id, 4 bytes][payload]`.
/// Normative twin: packages/ui/src/lib/relay/tunnel-codec.ts.
struct TunnelFrame: Equatable {
    enum Kind: UInt8 {
        case httpRequest = 1, httpBody, httpResponse, streamEnd, streamAbort
        case wsOpen, wsOpened, wsText, wsBinary, wsClose
        case ping, pong, deliveryAck
    }

    static let maxPayload = 65_526
    private static let moreFlag: UInt8 = 0x80

    let kind: Kind
    let stream: UInt32
    var payload = Data()
    var more = false

    init(_ kind: Kind, stream: UInt32, payload: Data = Data(), more: Bool = false) {
        self.kind = kind
        self.stream = stream
        self.payload = payload
        self.more = more
    }

    init(decoding data: Data) throws {
        let data = Data(data)
        guard data.count >= 5, let kind = Kind(rawValue: data[0] & ~Self.moreFlag) else { throw RelayError.brokenFrame }
        self.kind = kind
        more = data[0] & Self.moreFlag != 0
        stream = data[1..<5].reduce(0) { $0 << 8 | UInt32($1) }
        payload = Data(data.dropFirst(5))
    }

    var encoded: Data {
        Data([kind.rawValue | (more ? Self.moreFlag : 0)]) + stream.bigEndianData + payload
    }

    static func split(_ kind: Kind, stream: UInt32, payload: Data) -> [TunnelFrame] {
        guard payload.count > maxPayload else { return [TunnelFrame(kind, stream: stream, payload: payload)] }
        return stride(from: 0, to: payload.count, by: maxPayload).map { start in
            let end = min(start + maxPayload, payload.count)
            return TunnelFrame(kind, stream: stream, payload: payload.subdata(in: start..<end), more: end < payload.count)
        }
    }
}
