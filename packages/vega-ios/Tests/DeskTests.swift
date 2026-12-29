import Foundation
import Testing
@testable import Vega

struct DeskTests {
    @Test func theScreenStaysOnDuringACallAndOnTheDesk() {
        #expect(DeskTurn.keepsScreenOn(isInFront: true, isInCall: true, isDesk: false))
        #expect(DeskTurn.keepsScreenOn(isInFront: true, isInCall: false, isDesk: true))
    }

    @Test func theScreenGoesDarkAsUsualOtherwise() {
        #expect(!DeskTurn.keepsScreenOn(isInFront: true, isInCall: false, isDesk: false))
        #expect(!DeskTurn.keepsScreenOn(isInFront: false, isInCall: true, isDesk: true))
    }
}

/// The wave of a call, as bars in a given room.
struct VoiceWaveTests {
    private let room = CGSize(width: 110, height: 30)

    @Test func silenceIsARowOfDots() {
        let bars = VoiceWaveShape.bars(loudness: 0, at: 3, isCalm: false, in: room)
        #expect(bars.count == 13)
        #expect(bars.allSatisfy { abs($0.width - $0.height) < 0.001 && $0.midY == 15 })
    }

    @Test func aVoiceRaisesTheBarsWithinTheirRoom() {
        for time in stride(from: 0.0, to: 3, by: 0.1) {
            let quiet = VoiceWaveShape.bars(loudness: 0.3, at: time, isCalm: false, in: room)
            let loud = VoiceWaveShape.bars(loudness: 1, at: time, isCalm: false, in: room)
            #expect(zip(quiet, loud).allSatisfy { $0.height < $1.height })
            #expect(loud.allSatisfy { CGRect(origin: .zero, size: room).contains($0) })
        }
    }

    @Test func reducedMotionIsSmallAndDoesNotRipple() {
        let calm = VoiceWaveShape.bars(loudness: 1, at: 1, isCalm: true, in: room)
        #expect(calm == VoiceWaveShape.bars(loudness: 1, at: 2, isCalm: true, in: room))
        #expect(calm.allSatisfy { $0.height < room.height / 2 })
    }
}
