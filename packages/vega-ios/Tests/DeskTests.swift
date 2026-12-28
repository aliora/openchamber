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
