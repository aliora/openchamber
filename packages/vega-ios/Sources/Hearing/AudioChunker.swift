import AVFoundation

struct AudioChunk: @unchecked Sendable {
    let buffer: AVAudioPCMBuffer
    /// Root mean square, 0…1.
    let level: Float

    var sound: Data {
        buffer.int16ChannelData.map { Data(bytes: $0[0], count: Int(buffer.frameLength) * MemoryLayout<Int16>.size) } ?? Data()
    }

    /// Can go on with a sentence but not begin one.
    var silenced: AudioChunk { AudioChunk(buffer: buffer, level: 0) }

    var seconds: TimeInterval { Double(buffer.frameLength) / buffer.format.sampleRate }
}

/// Turns what the microphone delivers into short pieces the dictation understands. Used on the audio thread only.
final class AudioChunker {
    static let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private static let chunkFrames = 800

    private let converter: AVAudioConverter
    private var carry: [Int16] = []

    init?(from source: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: source, to: Self.format) else { return nil }
        converter.primeMethod = .none
        self.converter = converter
    }

    func push(_ buffer: AVAudioPCMBuffer) -> [AudioChunk] {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * Self.format.sampleRate / buffer.format.sampleRate) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: capacity) else { return [] }
        var given = false
        converter.convert(to: output, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        guard let samples = output.int16ChannelData?[0] else { return [] }
        carry.append(contentsOf: UnsafeBufferPointer(start: samples, count: Int(output.frameLength)))
        var chunks: [AudioChunk] = []
        while carry.count >= Self.chunkFrames {
            if let chunk = Self.chunk(carry.prefix(Self.chunkFrames)) { chunks.append(chunk) }
            carry.removeFirst(Self.chunkFrames)
        }
        return chunks
    }

    private static func chunk(_ samples: ArraySlice<Int16>) -> AudioChunk? {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return nil }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        var sum: Float = 0
        for (index, sample) in samples.enumerated() {
            buffer.int16ChannelData?[0][index] = sample
            let value = Float(sample) / 32_768
            sum += value * value
        }
        return AudioChunk(buffer: buffer, level: (sum / Float(samples.count)).squareRoot())
    }
}
