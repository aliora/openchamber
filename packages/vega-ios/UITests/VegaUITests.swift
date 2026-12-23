import XCTest

/// Walks through the app against `scripted-host.ts`. Its link comes in `TEST_RUNNER_VEGA_PAIRING_LINK`.
@MainActor
final class VegaUITests: XCTestCase {
    private let app = XCUIApplication()

    func testOneConversation() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)

        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 10))
        XCTAssert(app.buttons.containing(NSPredicate(format: "label CONTAINS 'Ödeme ekranı düzeni'")).firstMatch.waitForExistence(timeout: 5))
        shoot("sohbet")

        app.textFields["composer"].tap()
        app.textFields["composer"].typeText("Aynı düzeltmeyi öteki ekranlara da uygula, sonra bana hangi dosyaların değiştiğini kısaca anlat")
        shoot("klavye")
        app.buttons["Gönder"].tap()
        XCTAssert(line("Sen: Aynı düzeltmeyi").waitForExistence(timeout: 5))

        write("sayfa")
        let page = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Tam ekran: Haftalık özet'")).firstMatch
        XCTAssert(page.waitForExistence(timeout: 10))
        // The button is there a moment before the page is painted and scrolled into place.
        sleep(1)
        shoot("sayfa-satiri")
        page.tap()
        XCTAssert(app.webViews.staticTexts["Bu hafta 12 iş bitti."].waitForExistence(timeout: 10))
        shoot("sayfa")
        app.buttons["Kapat"].tap()

        write("soru")
        let answer = app.textFields["answer"]
        XCTAssert(answer.waitForExistence(timeout: 5))
        shoot("soru")
        answer.tap()
        answer.typeText("Turuncu")
        shoot("soru-klavye")
        app.buttons["Yanıtla"].tap()
        XCTAssert(line("Vega: Yanıtın iletildi: Turuncu").waitForExistence(timeout: 5))

        write("izin")
        XCTAssert(app.buttons["Onayla"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Bu tür işleri hep onayla"].exists)
        shoot("izin")
        app.buttons["Reddet"].tap()
        XCTAssert(line("Vega: Reddettin").waitForExistence(timeout: 5))

        write("kop")
        write("Yeniden bağlandın mı?")
        XCTAssert(line("Sen: Yeniden bağlandın mı?").waitForExistence(timeout: 10))
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].exists)
        shoot("yeniden-baglandi")
    }

    private func pair(_ link: String) {
        let field = app.textFields["pairing-link"]
        if !field.waitForExistence(timeout: 5) { unpair() }
        XCTAssert(field.waitForExistence(timeout: 5))
        shoot("eslestirme")
        field.tap()
        XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        field.typeText(link + "\n")
    }

    /// The Keychain outlives a deleted app, so an earlier run may have left its computer.
    private func unpair() {
        app.buttons["Seçenekler"].tap()
        app.buttons["Eşleştirmeyi kaldır"].tap()
        XCTAssert(app.staticTexts["Bu bilgisayarın eşleştirmesi kaldırılsın mı?"].waitForExistence(timeout: 5))
        app.buttons["Eşleştirmeyi kaldır"].firstMatch.tap()
    }

    private func write(_ text: String) {
        app.textFields["composer"].tap()
        app.textFields["composer"].typeText(text)
        app.buttons["Gönder"].tap()
    }

    private func line(_ start: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func shoot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
