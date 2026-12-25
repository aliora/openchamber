import AVFoundation
import Observation

/// Plays one recording or video at a time. In a call it leaves the audio session of the call as it is.
@MainActor @Observable
final class MediaPlayer {
    private(set) var item: MediaItem?
    private(set) var isPlaying = false
    private(set) var time = 0.0
    private(set) var duration = 0.0
    private(set) var problem: MediaProblem?
    /// Whether the phone sounds something that is not Vega; what the microphone hears then is not the user.
    private(set) var isAudible = false

    @ObservationIgnored let player = AVPlayer()
    @ObservationIgnored var isInCall: () -> Bool = { false }
    @ObservationIgnored private var stream: MediaStream?
    @ObservationIgnored private var watches: [NSKeyValueObservation] = []
    @ObservationIgnored private var clock: Any?
    @ObservationIgnored private var hasSession = false

    init() {
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] time in
            MainActor.assumeIsolated { self?.ticked(time.seconds) }
        }
        let changed: @Sendable () -> Void = { [weak self] in Task { @MainActor in self?.refresh() } }
        watches = [player.observe(\.timeControlStatus) { _, _ in changed() }, player.observe(\.isMuted) { _, _ in changed() },
                   player.observe(\.currentItem?.status) { _, _ in changed() }]
    }

    /// Starts a file, or goes on with the one that is open. A video in a call starts without sound, so Vega can still hear.
    func play(_ item: MediaItem, from library: MediaLibrary) {
        if self.item != item || problem != nil {
            let stream = MediaStream(item, library: library)
            (self.item, self.stream, problem, time, duration) = (item, stream, nil, 0, item.duration ?? 0)
            player.replaceCurrentItem(with: AVPlayerItem(asset: stream.asset))
            player.isMuted = item.kind == .video && isInCall()
        } else if duration > 0, time >= duration - 0.3 {
            seek(to: 0)
        }
        takeSession()
        player.play()
    }

    func pause() { player.pause() }

    func seek(to seconds: Double) {
        time = seconds
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func stop() {
        player.pause()
        player.replaceCurrentItem(with: nil)
        (item, stream, problem, time, duration) = (nil, nil, nil, 0, 0)
        refresh()
        if hasSession, !isInCall() { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        hasSession = false
    }

    private func takeSession() {
        guard !isInCall() else { return }
        hasSession = true
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    private func ticked(_ seconds: Double) {
        guard item != nil, seconds.isFinite, isPlaying else { return }
        time = seconds
        if let length = player.currentItem?.duration.seconds, length.isFinite, length > 0 { duration = length }
    }

    private func refresh() {
        isPlaying = player.timeControlStatus != .paused
        isAudible = player.timeControlStatus == .playing && !player.isMuted
        if item != nil, player.currentItem?.status == .failed { problem = stream?.problem ?? .unplayable }
    }
}
