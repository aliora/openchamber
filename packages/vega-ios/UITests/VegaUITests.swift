import XCTest

/// Walks through the app against `scripted-host.ts`. Its link comes in `TEST_RUNNER_VEGA_PAIRING_LINK`.
@MainActor
final class VegaUITests: XCTestCase {
    private let app = XCUIApplication()

    /// A test that failed with the phone on its side must not hand the desk view to the next one.
    override func setUp() async throws {
        XCUIDevice.shared.orientation = .portrait
    }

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

    /// New chat, reset, the list and what happens in another chat. The shots carry `VEGA_SHOT_PREFIX`; `koyu` in it draws
    /// them dark, `buyuk` large.
    func testChats() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        app.launch()
        pair(link)
        XCTAssert(app.buttons["Ekle"].waitForExistence(timeout: 20))
        try show("chats")
        XCTAssert(title("Ödeme ekranındaki derleme").waitForExistence(timeout: 10))
        shoot("\(name)-ust-cubuk")
        let transcript = app.scrollViews.firstMatch
        for part in 1...3 {
            let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 90 + 25 * part)))
            shoot("\(name)-kaydirma-\(part)")
        }

        try show("chatResult")
        shoot("\(name)-haber-sonuc")
        try show("chatApproval")
        let notice = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Eski yedekler sohbetinde'")).firstMatch
        XCTAssert(notice.waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-haber-onay")
        title("Ödeme ekranındaki derleme").tap()
        XCTAssert(app.navigationBars["Sohbetler"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-liste")
        app.swipeUp()
        sleep(1)
        shoot("\(name)-liste-tam")
        let search = app.searchFields.firstMatch
        search.tap()
        search.typeText("otel")
        XCTAssert(row("Pi5 yedeği").waitForNonExistence(timeout: 5))
        shoot("\(name)-arama")
        row("Tatil için otel").swipeLeft()
        app.buttons["Yeniden adlandır"].tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 5))
        field.typeText(" planı otel")
        app.alerts.buttons["Kaydet"].tap()
        XCTAssert(app.buttons.matching(NSPredicate(format: "label CONTAINS 'planı otel'")).firstMatch.waitForExistence(timeout: 5))
        row("Tatil için otel").tap()
        XCTAssert(line("Vega: Üç otel buldum").waitForExistence(timeout: 5))
        XCTAssertFalse(line("Vega: Derleme bitti").exists)

        XCTAssert(notice.exists)
        notice.tap()
        XCTAssert(app.buttons["Onayla"].waitForExistence(timeout: 5))
        XCTAssertFalse(notice.exists)
        app.buttons["Reddet"].tap()

        app.buttons["Yeni sohbet"].tap()
        XCTAssert(app.staticTexts["Ne yapalım?"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Yeni sohbet"].isEnabled)
        sleep(1)
        shoot("\(name)-bos")

        title("Yeni sohbet").tap()
        XCTAssert(row("Ödeme ekranındaki derleme").waitForExistence(timeout: 5))
        row("Ödeme ekranındaki derleme").tap()
        XCTAssert(title("Ödeme ekranındaki derleme").waitForExistence(timeout: 5))
        app.buttons["Seçenekler"].tap()
        app.buttons["Bağlamı sıfırla"].tap()
        XCTAssert(app.staticTexts["Bağlam sıfırlandı"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-sifirlama")
        XCTAssertLessThan(app.staticTexts["Bağlam sıfırlandı"].frame.maxY, app.textFields["composer"].frame.minY)
    }

    private func title(_ name: String) -> XCUIElement { app.buttons["Sohbet: \(name)"] }

    private func row(_ start: String) -> XCUIElement {
        app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    /// Everything Vega can show, and what a tap on it opens.
    func testMedia() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        for scene in ["image", "images", "video", "audio", "files", "gone", "rich", "picturePage"] {
            try show(scene)
            sleep(1)
            shoot("medya-\(scene)")
            if scene == "images" || scene == "video" {
                let last = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", scene == "video" ? "Video: " : "Resim: ")).allElementsBoundByIndex.last
                XCTAssertLessThan(try XCTUnwrap(last).frame.maxY, app.buttons["Ekle"].frame.minY, scene)
            }
        }
        try show("image")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Resim: '")).firstMatch.tap()
        sleep(1)
        shoot("medya-resim-tam")
        app.pinch(withScale: 2.5, velocity: 2)
        sleep(1)
        shoot("medya-resim-yakin")
        app.buttons["Kapat"].tap()
        try show("video")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Video: '")).firstMatch.tap()
        sleep(3)
        shoot("medya-video-oynuyor")
    }

    /// A video that waits is watched, sent back, taken back, approved and thrown away, and a newer file is never decided unseen.
    func testReviews() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let link = environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.buttons["Ekle"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["2 oturum seni bekliyor"].exists)
        defer { try? show("fresh") }

        // One bubble for the session with a video and the one that asks for permission.
        try show("reviews")
        let pill = app.buttons["2 oturum seni bekliyor"]
        XCTAssert(pill.waitForExistence(timeout: 20))
        shoot("\(name)-onay-giris")
        pill.tap()
        let session = row("Hikâye Shorts, Seni bekliyor")
        XCTAssert(session.waitForExistence(timeout: 10))
        shoot("\(name)-onay-liste")
        session.tap()
        let approve = app.buttons["Onayla"].firstMatch, undo = app.buttons["Geri al"].firstMatch, trash = app.buttons["Çöpe at"].firstMatch
        let fix = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Düzelt'")).firstMatch
        let video = app.buttons["Video: Fenerin son gecesi"].firstMatch
        XCTAssert(approve.waitForExistence(timeout: 10))
        XCTAssert(app.textFields["session-composer"].exists)
        sleep(3)
        shoot("\(name)-onay-oturum")
        XCTAssertLessThan(trash.frame.maxY, app.textFields["session-composer"].frame.minY, "it opens at the end of the question")

        reach(fix)
        XCTAssert(app.navigationBars["Düzeltme notu"].waitForExistence(timeout: 5))
        app.descendants(matching: .any)["review-note"].firstMatch.typeText("Ses biraz daha kısık olsun")
        shoot("\(name)-onay-not")
        app.navigationBars["Düzeltme notu"].buttons["Gönder"].tap()
        XCTAssert(undo.waitForExistence(timeout: 5))
        XCTAssert(app.staticTexts["Düzelt dedin"].exists)
        XCTAssert(line("Sen: Düzelt (fener): Ses biraz daha kısık olsun").waitForExistence(timeout: 5))
        XCTAssert(line("Tamam: Düzelt (fener)").waitForExistence(timeout: 10))
        shoot("\(name)-onay-duzelt")
        reach(undo)
        XCTAssert(approve.waitForExistence(timeout: 5))
        XCTAssert(line("Sen: Karar geri alındı (fener)").waitForExistence(timeout: 5))

        reach(trash)
        XCTAssert(app.staticTexts["Bu video çöpe atılsın mı?"].waitForExistence(timeout: 5))
        XCTAssertFalse(undo.exists)
        shoot("\(name)-onay-cop")
        app.buttons.matching(NSPredicate(format: "label == 'Çöpe at'")).allElementsBoundByIndex.first(where: \.isHittable)?.tap()
        XCTAssert(app.staticTexts["Çöpe attın"].waitForExistence(timeout: 5))
        reach(undo)
        XCTAssert(approve.waitForExistence(timeout: 5))

        // Over the whole screen, where the file changes behind the open page: the tap decides nothing.
        reach(video)
        XCTAssert(app.navigationBars["Fenerin son gecesi"].waitForExistence(timeout: 5))
        sleep(3)
        shoot("\(name)-onay-video")
        try show("reviewRenewed")
        reach(approve)
        let newer = app.buttons["Yeni videoyu aç"]
        XCTAssert(newer.waitForExistence(timeout: 5))
        shoot("\(name)-onay-degisti")
        newer.tap()
        XCTAssert(newer.waitForNonExistence(timeout: 5))
        XCTAssert(approve.waitForExistence(timeout: 5))
        reach(approve)
        XCTAssert(app.staticTexts["Onayladın"].waitForExistence(timeout: 5))
        shoot("\(name)-onay-onaylandi")
        app.buttons["Kapat"].firstMatch.tap()
        XCTAssert(line("Sen: Onayla (fener)").waitForExistence(timeout: 5))
        leaveSession()

        // Two videos of one session are one that waits, and it opens at once.
        try show("reviewTwo")
        let one = app.buttons["1 oturum seni bekliyor"]
        XCTAssert(one.waitForExistence(timeout: 20))
        one.tap()
        XCTAssert(approve.waitForExistence(timeout: 10))
        XCTAssertEqual(app.staticTexts.matching(identifier: "Bu videoyu onaylıyor musun?").count, 2)
        XCTAssert(app.staticTexts["Notun: Son cümle daha yavaş okunsun"].exists)
        shoot("\(name)-onay-iki")
        leaveSession()

        // Whether it goes out is a question of its own, in the session and over the whole screen.
        try show("reviewPublish")
        XCTAssert(one.waitForExistence(timeout: 20))
        one.tap()
        let publish = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Yayınla'")).firstMatch
        XCTAssert(publish.waitForExistence(timeout: 10))
        XCTAssert(app.staticTexts["Bu video YouTube'da yayınlansın mı?"].exists)
        XCTAssert(publish.label.hasSuffix("20:00"))
        XCTAssertFalse(approve.exists)
        sleep(2)
        shoot("\(name)-onay-yayin")
        XCTAssertLessThan(trash.frame.maxY, app.textFields["session-composer"].frame.minY, "it opens at the end of the question")
        reach(video)
        XCTAssert(app.navigationBars["Fenerin son gecesi"].waitForExistence(timeout: 5))
        sleep(2)
        shoot("\(name)-onay-yayin-video")
        reach(app.buttons["Yayınla"].firstMatch)
        XCTAssert(app.staticTexts["Yayınla dedin"].waitForExistence(timeout: 5))
        app.buttons["Kapat"].firstMatch.tap()
        XCTAssert(line("Sen: Yayınla (fener)").waitForExistence(timeout: 5))
        shoot("\(name)-onay-yayinla-dedin")
        leaveSession()

        // The machine of the session is away, and the video is watched and decided all the same.
        try show("reviewAway")
        XCTAssert(one.waitForExistence(timeout: 20))
        one.tap()
        XCTAssert(approve.waitForExistence(timeout: 10))
        XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'ulaşılamıyor'")).firstMatch.waitForExistence(timeout: 5))
        shoot("\(name)-onay-uzak")
        reach(video)
        XCTAssert(app.navigationBars["Fenerin son gecesi"].waitForExistence(timeout: 5))
        app.buttons["Kapat"].firstMatch.tap()
        XCTAssert(approve.waitForExistence(timeout: 5))
        reach(approve)
        XCTAssert(undo.waitForExistence(timeout: 5))
        leaveSession()

        // Without a session the video has a page of its own.
        try show("reviewLoose")
        XCTAssert(one.waitForExistence(timeout: 20))
        one.tap()
        XCTAssert(approve.waitForExistence(timeout: 10))
        XCTAssertFalse(app.textFields["session-composer"].exists)
        sleep(2)
        shoot("\(name)-onay-oturumsuz")
        reach(approve)
        XCTAssert(undo.waitForExistence(timeout: 5))
        openMenu()
        app.buttons["Vega"].firstMatch.tap()

        guard environment["VEGA_NOTICES"] != nil else { return }
        // A tapped notice leads to its session with the video open, over a sheet that was open. The phone
        // registers once the computer has told it about notices.
        try show("notices")
        try show("reviewTwo")
        XCTAssert(one.waitForExistence(timeout: 20))
        openSettings()
        XCTAssert(app.staticTexts["Bildirim izni açık"].waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        try show("noticeReview")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notice = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Video onay bekliyor'")).firstMatch
        XCTAssert(notice.waitForExistence(timeout: 30))
        shoot("\(name)-onay-bildirim")
        notice.tap()
        XCTAssert(app.navigationBars["Fenerin son gecesi"].waitForExistence(timeout: 20))
        XCTAssert(approve.waitForExistence(timeout: 5))
        app.buttons["Kapat"].firstMatch.tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 5))
    }

    /// Two hundred rows of very different heights: it opens at the end, scrolls up and comes back.
    func testLongConversation() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("long")
        sleep(2)
        shoot("uzun-son")
        let end = line("Vega: Satır 200.")
        XCTAssertLessThan(end.frame.maxY, app.buttons["Ekle"].frame.minY)
        XCTAssertGreaterThan(end.frame.minY, app.frame.midY)
        for _ in 0..<12 { app.swipeDown(velocity: .fast) }
        shoot("uzun-yukari")
        app.buttons["En son mesaja in"].tap()
        sleep(2)
        shoot("uzun-geri")
        XCTAssertLessThan(end.frame.maxY, app.buttons["Ekle"].frame.minY)
        XCTAssertGreaterThan(end.frame.minY, app.frame.midY)
    }

    /// The same files in the dark with large text.
    func testMediaDarkAndLarge() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        XCUIDevice.shared.appearance = .dark
        defer { XCUIDevice.shared.appearance = .light }
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        pair(link)
        XCTAssert(app.buttons["Ekle"].waitForExistence(timeout: 20))
        for scene in ["images", "video", "audio", "files", "gone", "rich", "picturePage"] {
            try show(scene)
            sleep(1)
            shoot("koyu-\(scene)")
        }
    }

    /// One screenshot of every state the live screen has, outside a call and in one.
    func testLiveScreen() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))

        try show("empty")
        XCTAssert(app.staticTexts["Ne yapalım?"].waitForExistence(timeout: 15))
        shoot("bos")
        try show("work")
        XCTAssert(app.staticTexts["Boş alanı ölçüyor"].firstMatch.waitForExistence(timeout: 15))
        shoot("tek-is")
        try show("sub")
        shoot("alt-oturum")
        app.buttons["1 oturum seni bekliyor"].tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 15))
        leaveSession()
        for (scene, name) in [("longWork", "uzun-baslik"), ("error", "hata"), ("waiting", "seni-bekliyor"), ("done", "bitti-kapali")] {
            try show(scene)
            shoot(name)
        }
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'Pi5 yedeğini'")).firstMatch.tap()
        XCTAssert(app.staticTexts["Pi5'e bağlanıyor"].waitForExistence(timeout: 15))
        shoot("bitti-acik")

        try show("talk")
        call()
        shoot("dinliyor")
        app.buttons["Mikrofonu kapat"].tap()
        // The room may still be making Vega talk.
        XCTAssert(cube(says: "Vega seni duymuyor").waitForExistence(timeout: 30))
        XCTAssertFalse(cube(says: "Dinliyor").exists)
        shoot("mikrofon-kapali")
        try show("work")
        try show("thinking")
        shoot("gorusme-calisiyor")
        XCUIDevice.shared.press(.home)
        sleep(2)
        shoot("ada-kompakt")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.035)).press(forDuration: 1.2)
        sleep(1)
        shoot("ada-genis")
        XCUIDevice.shared.press(.home)
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        sleep(2)
        XCUIDevice.shared.press(.home)
        let consent = springboard.buttons.matching(NSPredicate(format: "label IN {'İzin Ver', 'Allow'}")).firstMatch
        if consent.waitForExistence(timeout: 5) { consent.tap() }
        sleep(2)
        shoot("kilit-ekrani")
        try show("waiting")
        sleep(4)
        shoot("kilit-ekrani-bekliyor")
        XCUIDevice.shared.press(.home)
        sleep(1)
        app.activate()
        XCTAssert(app.buttons["Görüşmeyi bitir"].waitForExistence(timeout: 10))
        try show("speaking")
        shoot("konusuyor")
        app.buttons["Görüşmeyi bitir"].tap()
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 15))
    }

    /// On the phone's speaker the microphone rests while Vega speaks, until a tap on the cube silences her.
    /// The shots carry `VEGA_SHOT_PREFIX`.
    func testSilence() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        if name.contains("buyuk") {
            // Not before pairing: the largest text pushes the link's field off the screen.
            app.terminate()
            app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
            app.launch()
            XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        }
        try show("talk")
        shoot("\(name)-kapali")
        let closed = homeBar.frame
        call()
        let speaking = cube(says: "Susturmak için küpe dokun")
        let listening = cube(says: "Dinliyor")
        // Sound in the room may make her ask to repeat it.
        XCTAssert(speaking.waitForNonExistence(timeout: 10))
        XCTAssert(listening.waitForExistence(timeout: 10))
        let controls = ["Mikrofonu kapat", "Görüşmeyi bitir"].map { app.buttons[$0] }
        let places = controls.map(\.frame)
        let quiet = listening.frame
        let pages = ["Oturumlar", "Vega", "Ayarlar"].map(tab)
        let bar = homeBar.frame
        XCTAssertLessThanOrEqual(bar.height, 64)
        // It is the bar from before the call, only narrower.
        XCTAssertLessThan(bar.width, closed.width)
        for (now, before) in [(bar.minY, closed.minY), (bar.maxY, closed.maxY), (bar.midX, closed.midX)] { XCTAssertEqual(now, before, accuracy: 1) }
        XCTAssertEqual(pages[1].frame, quiet)
        XCTAssertEqual(quiet.midX, app.frame.midX, accuracy: 1)
        for page in pages.map(\.frame) { XCTAssert(bar.contains(page)) }
        // The microphone stands left of the bar and the end right of it, all in one row.
        XCTAssertLessThan(places[0].maxX, bar.minX)
        XCTAssertGreaterThan(places[1].minX, bar.maxX)
        for place in places + pages.map(\.frame) {
            XCTAssertEqual(place.midY, quiet.midY, accuracy: 1)
            XCTAssert(app.frame.contains(place) && min(place.width, place.height) >= 44)
        }
        // The wave has its own room between the chat and the bar.
        XCTAssertLessThan(try XCTUnwrap(app.scrollViews.firstMatch.staticTexts.allElementsBoundByIndex.last).frame.maxY, bar.minY - 30)
        shoot("\(name)-dinliyor")

        try show("longSpeech")
        XCTAssert(speaking.waitForExistence(timeout: 5))
        XCTAssert((speaking.value as? String)?.hasPrefix("Anlatıyor") == true)
        XCTAssertFalse(app.buttons["Vega'yı sustur"].exists)
        XCTAssertEqual(controls.map(\.frame), places)
        XCTAssertEqual(speaking.frame, quiet)
        XCTAssert(controls.allSatisfy(\.isHittable))
        // Past the first sentence: the pause between two may not open the microphone.
        sleep(3)
        shoot("\(name)-anlatiyor")
        XCTAssert(speaking.exists)
        speaking.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssert(speaking.waitForNonExistence(timeout: 2))
        XCTAssert(listening.waitForExistence(timeout: 2))
        XCTAssertEqual(controls.map(\.frame), places)
        shoot("\(name)-susturuldu")
        controls[0].tap()
        XCTAssert(cube(says: "Mikrofon kapalı").waitForExistence(timeout: 5))
        shoot("\(name)-mikrofon-kapali")
        // The bar is the same on every page.
        for page in [pages[0], pages[2], pages[1]] {
            page.tap()
            XCTAssert(page.waitForExistence(timeout: 5) && page.isSelected)
            sleep(1)
            XCTAssertEqual(homeBar.frame, bar)
            shoot("\(name)-\(page.label)")
        }
        app.buttons["Mikrofonu aç"].tap()
        XCTAssert(listening.waitForExistence(timeout: 5))

        // The speaker is in the menu, and the chat says when it is off.
        app.buttons["Seçenekler"].tap()
        app.buttons["Vega'nın sesini kapat"].tap()
        XCTAssert(app.staticTexts["Vega'nın sesi kapalı."].waitForExistence(timeout: 5))
        shoot("\(name)-ses-kapali")
        app.buttons["Sesi aç"].tap()
        XCTAssert(app.staticTexts["Vega'nın sesi kapalı."].waitForNonExistence(timeout: 5))

        // From another page the first tap on the cube leads to Vega and lets her talk.
        pages[0].tap()
        try show("longSpeech")
        XCTAssert(cube(says: "Anlatıyor").waitForExistence(timeout: 5))
        sleep(2)
        shoot("\(name)-oturumlar-anlatiyor")
        pages[1].tap()
        XCTAssert(speaking.waitForExistence(timeout: 5) && pages[1].isSelected)
        speaking.tap()
        XCTAssert(listening.waitForExistence(timeout: 5))

        try show("longSpeech")
        XCTAssert(speaking.waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssert(springboard.images["Anlatıyor"].firstMatch.waitForExistence(timeout: 10))
        sleep(2)
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.035)).press(forDuration: 1.2)
        let onIsland = springboard.buttons["Vega'yı sustur"].firstMatch
        XCTAssert(onIsland.waitForExistence(timeout: 5))
        shoot("\(name)-sustur-ada")
        onIsland.tap()
        XCTAssert(onIsland.waitForNonExistence(timeout: 5))
        app.activate()
        XCTAssert(app.buttons["Görüşmeyi bitir"].waitForExistence(timeout: 10))
        XCTAssert(speaking.waitForNonExistence(timeout: 10))
        app.buttons["Görüşmeyi bitir"].tap()
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 15))
        XCTAssert(app.buttons["call-cube"].waitForNonExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(homeBar.frame, closed)
        for control in controls { XCTAssertFalse(control.exists) }
        shoot("\(name)-bitti")
    }

    /// A question read out on the phone's speaker: the card is usable above the cube, and a tap on an option
    /// silences Vega and answers. The shots carry `VEGA_SHOT_PREFIX`.
    func testSpokenQuestion() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "okunan"
        continueAfterFailure = false
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("talk")
        call()
        let cube = self.cube(says: "Susturmak için küpe dokun")
        XCTAssert(cube.waitForNonExistence(timeout: 10))

        try show("spokenQuestion")
        XCTAssert(cube.waitForExistence(timeout: 5))
        let question = app.staticTexts["Raporu ne zaman göndereyim?"]
        let option = app.buttons["Yarın sabah, Saat dokuzda"]
        XCTAssert(option.waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-sustur-kart")
        let end = app.buttons["Görüşmeyi bitir"]
        XCTAssert(cube.isHittable && end.isHittable)
        XCTAssertLessThanOrEqual(cube.frame.maxY, app.frame.maxY)
        XCTAssertLessThan(question.frame.maxY, cube.frame.minY)
        for _ in 0..<4 where option.frame.maxY > cube.frame.minY { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertLessThanOrEqual(option.frame.maxY, cube.frame.minY)
        XCTAssert(cube.exists)
        option.tap()
        XCTAssert(cube.waitForNonExistence(timeout: 2))
        XCTAssert(line("Vega: Yanıtın iletildi: Yarın sabah").waitForExistence(timeout: 5))
        XCTAssertFalse(option.exists)
        XCTAssertFalse(cube.exists)
        shoot("\(name)-cevap-susturdu")
        end.tap()
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 15))
    }

    /// Vega put to sleep and woken, outside a call and in one.
    func testNap() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("awake")
        try show("work")
        app.buttons["Seçenekler"].tap()
        app.buttons["Uyut"].tap()
        let wake = app.buttons["Uyandır"]
        XCTAssert(wake.waitForExistence(timeout: 10))
        XCTAssert(line("Uyuyor · 1 iş sürüyor").exists)
        write("Bunu sonra okursun")
        let heading = app.staticTexts["Uyurken söylediklerin"]
        XCTAssert(heading.waitForExistence(timeout: 10))
        try show("napNotes")
        let all = app.buttons["Tümünü göster (9)"]
        XCTAssert(all.waitForExistence(timeout: 10))
        sleep(1)
        shoot("uyuyor")
        all.tap()
        XCTAssert(app.buttons["Bitti"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("uyuyor-notlar")
        app.buttons["Bitti"].tap()
        XCTAssert(app.buttons["Bitti"].waitForNonExistence(timeout: 5))
        app.buttons["Uyku notlarını sil"].tap()
        XCTAssert(heading.waitForNonExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssert(wake.waitForExistence(timeout: 20))
        wake.tap()
        XCTAssert(wake.waitForNonExistence(timeout: 10))
        shoot("uyandi")

        call()
        try show("work")
        try show("timedNap")
        XCTAssert(wake.waitForExistence(timeout: 10))
        shoot("uyuyor-gorusme")
        // Only the ears are closed: Vega speaks, and what waits is decided on its card.
        try show("longSpeech")
        XCTAssert(wake.waitForNonExistence(timeout: 5))
        shoot("uyurken-konusuyor")
        try show("listening")
        XCTAssert(wake.waitForExistence(timeout: 60))
        XCTAssertFalse(heading.exists)
        try show("mail")
        XCTAssert(app.buttons["Reddet"].waitForExistence(timeout: 5))
        XCTAssert(wake.exists)
        shoot("uyurken-izin")
        app.buttons["Reddet"].tap()
        XCTAssert(line("Vega: Reddettin").waitForExistence(timeout: 5))
        try show("work")
        XCUIDevice.shared.press(.home)
        sleep(2)
        shoot("uyuyor-ada")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.035)).press(forDuration: 1.2)
        sleep(1)
        shoot("uyuyor-ada-genis")
        springboard.buttons["Uyandır"].firstMatch.tap()
        sleep(2)
        app.activate()
        XCTAssert(app.buttons["Görüşmeyi bitir"].waitForExistence(timeout: 10))
        XCTAssertFalse(wake.exists)
        app.buttons["Görüşmeyi bitir"].tap()
        // The next test starts from the jobs, not from this work.
        try show("talk")
    }

    /// The phone on its side: the desk view with and without a call, and the pages that stay upright.
    func testDesk() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "masa"
        continueAfterFailure = false
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        defer { XCUIDevice.shared.orientation = .portrait }
        app.launch()
        pair(link)
        let desk = app.buttons["desk-status"]
        let composer = app.textFields["composer"]
        XCTAssert(composer.waitForExistence(timeout: 20))
        func turn(_ orientation: UIDeviceOrientation) {
            XCUIDevice.shared.orientation = orientation
            sleep(2)
        }
        func shows(_ status: String) {
            let shown = app.buttons.matching(NSPredicate(format: "identifier == 'desk-status' AND value BEGINSWITH %@", status)).firstMatch
            XCTAssert(shown.waitForExistence(timeout: 30), "\(status), not \(desk.exists ? "\(desk.value ?? "")" : "nothing")")
            XCTAssert(app.frame.contains(shown.frame))
        }

        composer.tap()
        composer.typeText("Yarım kalan")
        try show("talk")
        turn(.landscapeLeft)
        shows("Görüşme kapalı")
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        // VoiceOver may not reach the page underneath.
        XCTAssertFalse(composer.exists)
        XCTAssertFalse(tab("Ayarlar").exists)
        for title in ["Seçenekler", "Menü"] { XCTAssertFalse(app.buttons[title].exists, title) }
        let onDesk = app.descendants(matching: .any).matching(identifier: "desk").firstMatch
        XCTAssert(line("Vega: Bakıyorum.").isHittable)
        XCTAssert(line("Sen: Pi5 yedeği alınmış mı?").exists)
        shoot("\(name)-kapali")
        call()
        shows("Dinliyor")
        for title in ["Mikrofonu kapat", "Vega'nın sesini kapat", "Görüşmeyi bitir"] { XCTAssert(onDesk.buttons[title].isHittable, title) }
        // One thin column: the cube, then the buttons under each other, with the chat beside it.
        let column = [desk] + ["Mikrofonu kapat", "Vega'nın sesini kapat", "Görüşmeyi bitir"].map { onDesk.buttons[$0] }
        for (upper, lower) in zip(column.map(\.frame), column.dropFirst().map(\.frame)) {
            XCTAssertLessThan(upper.maxY, lower.minY)
            XCTAssertEqual(upper.midX, lower.midX, accuracy: 1)
            XCTAssert(app.frame.contains(lower) && min(lower.width, lower.height) >= 44)
        }
        XCTAssertGreaterThan(onDesk.scrollViews.firstMatch.frame.width, app.frame.width * 0.6)
        onDesk.buttons["Mikrofonu kapat"].tap()
        shows("Mikrofon kapalı")
        shoot("\(name)-mikrofon-kapali")
        onDesk.buttons["Görüşmeyi bitir"].tap()
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 2, dy: 0))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: 300, dy: 0)))
        shows("Görüşme kapalı")
        try show("work")
        shows("Çalışıyor")
        turn(.landscapeRight)
        shows("Çalışıyor")
        turn(.portrait)
        XCTAssert(desk.waitForNonExistence(timeout: 5))
        XCTAssertEqual(composer.value as? String, "Yarım kalan")

        tab("Ayarlar").tap()
        turn(.landscapeLeft)
        XCTAssertLessThan(app.frame.width, app.frame.height)
        XCTAssertFalse(desk.exists)
        shoot("\(name)-ayarlar-dikey")
        turn(.portrait)
        tab("Vega").tap()
        app.buttons["Gönder"].firstMatch.tap()

        try show("talk")
        call()
        turn(.landscapeLeft)
        shows("Dinliyor")
        try show("done")
        shoot("\(name)-dinliyor")
        try show("longSpeech")
        shows("Anlatıyor")
        sleep(2)
        shoot("\(name)-anlatiyor")
        try show("listening")
        try show("timedNap")
        shows("Uyuyor")
        XCTAssert(onDesk.buttons["Uyandır"].waitForExistence(timeout: 5))
        shoot("\(name)-uyuyor")
        try show("mail")
        func scroll(to button: XCUIElement) {
            for _ in 0..<12 where button.frame.maxY > app.frame.maxY { onDesk.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        }
        // At the largest text a swipe may leave the button's edge off the screen, so the middle is what counts.
        func press(_ button: XCUIElement) {
            XCTAssert(app.frame.contains(CGPoint(x: button.frame.midX, y: button.frame.midY)))
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssert(button.waitForNonExistence(timeout: 5))
        }
        let refuse = onDesk.buttons["Reddet"]
        XCTAssert(refuse.waitForExistence(timeout: 5))
        shoot("\(name)-izin")
        scroll(to: refuse)
        shoot("\(name)-izin-dugmeler")
        press(refuse)
        try show("choice")
        let option = onDesk.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Yarın sabah'")).firstMatch
        XCTAssert(option.waitForExistence(timeout: 5))
        shoot("\(name)-soru")
        scroll(to: option)
        press(option)
        turn(.portrait)
        XCTAssert(desk.waitForNonExistence(timeout: 5))
        shoot("\(name)-dik")
        app.buttons["Görüşmeyi bitir"].tap()
        try show("awake")
        try show("talk")

        turn(.landscapeLeft)
        app.terminate()
        app.launch()
        shows("Görüşme kapalı")
        turn(.portrait)
        XCTAssert(composer.waitForExistence(timeout: 5))
    }

    /// The approval card on every way out. Face ID is answered from outside, see `faceID`.
    func testApprovalCard() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "onay"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        // A face enrolled after the first tap would come too late for it.
        try show("face-enrolled")
        let today = app.buttons["Onayla, bugün tekrar sorma"]

        try show("order")
        XCTAssert(app.buttons["Onayla"].waitForExistence(timeout: 20))
        XCTAssertFalse(today.exists)
        shoot("\(name)-siparis")
        app.buttons["Reddet"].tap()
        XCTAssert(line("Vega: Reddettin").waitForExistence(timeout: 5))

        try show("mail")
        XCTAssert(today.waitForExistence(timeout: 20))
        sleep(1)
        shoot("\(name)-mail")
        XCTAssertLessThanOrEqual(app.buttons["Reddet"].frame.maxY, app.textFields["composer"].frame.minY)
        guard ProcessInfo.processInfo.environment["VEGA_FACE_ID"] != nil else { return }

        today.tap()
        faceID("nomatch")
        shoot("\(name)-face-id")
        let cancel = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(NSPredicate(format: "label IN {'Vazgeç', 'Cancel', 'İptal'}")).firstMatch
        if cancel.waitForExistence(timeout: 5) { cancel.tap() }
        XCTAssert(line("Onaylanmadı, hiçbir şey yapılmadı").waitForExistence(timeout: 10))
        XCTAssertFalse(line("Vega: Onayın geldi").exists)
        shoot("\(name)-iptal")

        today.tap()
        faceID("match")
        XCTAssert(line("Vega: Onayın geldi, iş sürüyor. today faceid").waitForExistence(timeout: 15))
        shoot("\(name)-onaylandi")

        try show("mail")
        try show("spokenYes")
        faceID("match")
        XCTAssert(line("Vega: Onayın geldi, iş sürüyor. once faceid").waitForExistence(timeout: 15))
    }

    /// Every kind of question card and what is left of it. The shots carry `VEGA_SHOT_PREFIX`; `buyuk` in it draws them large, `koyu` dark.
    func testQuestionCards() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "soru"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))

        try show("yesNo")
        XCTAssert(app.buttons["Evet, hazırla"].waitForExistence(timeout: 10))
        XCTAssertFalse(line("Vega: Bugün için").exists)
        let header = app.staticTexts["Deneme bilgisayarı"]
        XCTAssertGreaterThan(app.staticTexts["Bugün için kısa bir hatırlatma maili hazırlayayım mı?"].frame.minY, header.frame.maxY)
        shoot("\(name)-evet-hayir")
        app.buttons["Evet, hazırla"].tap()
        XCTAssert(line("Vega: Yanıtın iletildi: Evet, hazırla").waitForExistence(timeout: 5))
        XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH 'Sen: Evet, hazırla'")).firstMatch.exists)
        XCTAssertFalse(app.buttons["Hayır"].exists)
        shoot("\(name)-cevaplandi")

        try show("choice")
        XCTAssert(app.buttons["Yarın sabah, Saat dokuzda"].waitForExistence(timeout: 10))
        XCTAssertGreaterThan(app.staticTexts["Raporu ne zaman göndereyim?"].frame.minY, header.frame.maxY)
        shoot("\(name)-secenekli")
        app.buttons["Yarın sabah, Saat dokuzda"].tap()
        XCTAssert(line("Vega: Yanıtın iletildi: Yarın sabah").waitForExistence(timeout: 5))

        try show("openQuestion")
        let answer = app.textFields["answer"]
        XCTAssert(answer.waitForExistence(timeout: 10))
        shoot("\(name)-acik")
        answer.tap()
        answer.typeText("Eski dosyaları listele")
        shoot("\(name)-acik-klavye")
        app.buttons["Yanıtla"].tap()
        XCTAssert(line("Vega: Yanıtın iletildi: Eski dosyaları listele").waitForExistence(timeout: 5))

        try show("form")
        let send = app.buttons["send-answers"]
        XCTAssert(send.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(app.staticTexts["Hangi renk kullanılsın?"].frame.minY, header.frame.maxY)
        XCTAssertFalse(send.isEnabled)
        shoot("\(name)-cok-sorulu")
        let color = app.buttons["Mavi, Öteki ekranlarla aynı"]
        for _ in 0..<6 where !color.isHittable || color.frame.minY < header.frame.maxY + 12 { app.scrollViews.firstMatch.swipeDown(velocity: .slow) }
        color.tap()
        XCTAssert(app.staticTexts["Koyu temada da mavi mi olsun?"].waitForExistence(timeout: 5))
        // The tab bar has an "Ayarlar" of its own.
        for page in ["Ödeme", "Ayarlar"] {
            for _ in 0..<4 where app.scrollViews.buttons[page].frame.maxY > app.textFields["composer"].frame.minY { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
            app.scrollViews.buttons[page].tap()
        }
        XCTAssert(send.isEnabled)
        shoot("\(name)-cok-secim")
        for _ in 0..<4 where send.frame.maxY > app.textFields["composer"].frame.minY { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        send.tap()
        XCTAssert(line("Vega: Yanıtın iletildi: Mavi, Ödeme, Ayarlar").waitForExistence(timeout: 5))
        shoot("\(name)-cok-cevaplandi")
        try show("talk")
    }

    /// The scripted computer hands the notices to the simulator in Apple's place, so it needs `VEGA_SIMULATOR`.
    func testNotices() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let link = environment["VEGA_PAIRING_LINK"], environment["VEGA_NOTICES"] != nil else { throw XCTSkip("no scripted host") }
        let name = environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))

        try show("notices")
        defer { try? show("fresh") }
        openSettings()
        XCTAssert(app.staticTexts["Bildirim izni açık"].waitForExistence(timeout: 5))
        let started = app.switches["scheduledStarted"]
        sleep(1)
        shoot("\(name)-bildirimler")
        for _ in 0..<4 where !started.isHittable { app.swipeUp() }
        XCTAssertEqual(started.value as? String, "0")
        started.switches.firstMatch.tap()
        wait(for: [expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: started)], timeout: 5)

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notice = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Ödeme ekranı düzeni'")).firstMatch
        XCUIDevice.shared.press(.home)
        try show("noticePermission")
        XCTAssert(notice.waitForExistence(timeout: 15))
        shoot("\(name)-bildirim-izin")
        notice.tap()
        XCTAssert(app.staticTexts["Geri alınamaz"].waitForExistence(timeout: 20))
        XCTAssert(app.textFields["session-composer"].exists)
        let options = app.navigationBars.buttons["Seçenekler"]
        options.tap()
        app.buttons["Bildirimleri sustur"].tap()
        options.tap()
        XCTAssert(app.buttons["Bildirimleri aç"].waitForExistence(timeout: 5))
        shoot("\(name)-bildirim-oturumu")

        XCUIDevice.shared.press(.home)
        try show("noticeQuestion")
        XCTAssert(notice.waitForExistence(timeout: 15))
        notice.press(forDuration: 1.5)
        let reply = springboard.buttons["Yanıtla"]
        XCTAssert(reply.waitForExistence(timeout: 10))
        shoot("\(name)-bildirim-soru")
        reply.tap()
        XCTAssert(springboard.keyboards.firstMatch.waitForExistence(timeout: 10))
        springboard.typeText("Yedekleri kontrol et")
        shoot("\(name)-bildirim-cevap")
        springboard.buttons["Gönder"].tap()
        XCTAssertFalse(springboard.staticTexts["Cevap gitmedi"].waitForExistence(timeout: 6))
        app.activate()
        XCTAssert(app.staticTexts["Çalışıyor"].firstMatch.waitForExistence(timeout: 10))
    }

    /// What the phone kept stands in while a machine or the line is away, and catches up by itself.
    func testOffline() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let link = environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("notices")
        defer { try? show("fresh") }
        try show("sessionPermission")
        let session = row("Ödeme ekranı düzeni"), kept = line("Üç dosya değişti"), news = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Sen yokken bitti'"))
        openSessions()
        XCTAssert(session.waitForExistence(timeout: 10))
        session.tap()
        XCTAssert(kept.waitForExistence(timeout: 10))
        let approve = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Onayla'")).firstMatch
        XCTAssert(approve.waitForExistence(timeout: 5))
        XCTAssert(approve.isEnabled)

        try show("machineAway")
        XCTAssert(line("Deneme bilgisayarı şu an ulaşılamıyor, son hâli").waitForExistence(timeout: 5))
        XCTAssert(kept.exists)
        shoot("\(name)-cevrimdisi-makine")
        try show("machineBack")
        XCTAssert(news.firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(line("Deneme bilgisayarı şu an ulaşılamıyor").exists)

        try show("sessionPermission")
        XCTAssert(approve.waitForExistence(timeout: 5))
        try show("lineCut")
        XCTAssert(line("Bağlantı yok, son hâli").waitForExistence(timeout: 20))
        XCTAssert(line("Bağlantı yok. Gelince cevaplayabilirsin.").exists)
        XCTAssertFalse(approve.isEnabled)
        shoot("\(name)-cevrimdisi-izin")

        // Another start of the app, still without a line: the list and the session come from the phone.
        app.terminate()
        app.launch()
        openSessions()
        XCTAssert(session.waitForExistence(timeout: 10))
        shoot("\(name)-cevrimdisi-liste")
        session.tap()
        XCTAssert(kept.waitForExistence(timeout: 3))
        XCTAssert(line("Bağlantı yok, son hâli").exists)
        shoot("\(name)-cevrimdisi-oturum")
        let before = news.count
        try show("saidMeanwhile")
        try show("lineBack")
        wait(for: [expectation(for: NSPredicate { _, _ in news.count > before }, evaluatedWith: nil)], timeout: 40)
        XCTAssertFalse(line("Bağlantı yok, son hâli").exists)

        guard environment["VEGA_NOTICES"] != nil else { return }
        try show("slowNet")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notice = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Ödeme ekranı düzeni'")).firstMatch
        app.terminate()
        try show("noticePermission")
        XCTAssert(notice.waitForExistence(timeout: 15))
        notice.tap()
        XCTAssert(line("Yenileniyor, son hâli").waitForExistence(timeout: 10))
        XCTAssert(kept.exists)
        shoot("\(name)-cevrimdisi-bildirim")
        XCTAssert(line("Yenileniyor, son hâli").waitForNonExistence(timeout: 15))
        XCTAssert(approve.waitForExistence(timeout: 5))
    }

    /// What a session of the list waits for is answered in the same sheet. The shots carry `VEGA_SHOT_PREFIX`.
    func testSessionPanel() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        let send = app.buttons["send-answers"]

        // An older computer has no chat to open, so its finished sessions open here too.
        try show("oldServer")
        try show("sessionQuestion")
        app.buttons["1 oturum seni bekliyor"].tap()
        XCTAssert(send.waitForExistence(timeout: 10))
        XCTAssert(app.staticTexts["Ödeme ekranı düzeni"].exists)
        XCTAssertFalse(send.isEnabled)
        sleep(1)
        shoot("\(name)-panel-soru")
        reach(app.buttons["Turuncu, Beyaz zeminde daha okunaklı"])
        for page in ["Ödeme", "Ayarlar"] { reach(app.scrollViews.buttons[page]) }
        shoot("\(name)-panel-soru-secili")
        reach(send)
        XCTAssert(send.waitForNonExistence(timeout: 10))
        openSessions()
        XCTAssert(row("Ödeme ekranı düzeni, Çalışıyor").waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-panel-sonra")

        row("Test yardımcısı").tap()
        XCTAssert(app.staticTexts["Üç dosya değişti, testlerin hepsi geçti."].waitForExistence(timeout: 10))
        XCTAssert(app.buttons["OpenChamber'da aç"].exists)
        sleep(1)
        shoot("\(name)-panel-bitmis")
        app.buttons["Kapat"].tap()
        XCTAssert(app.buttons["OpenChamber'da aç"].waitForNonExistence(timeout: 5))

        try show("sessionPermission")
        row("Ödeme ekranı düzeni, Seni bekliyor").tap()
        XCTAssert(app.staticTexts["Geri alınamaz"].waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-panel-izin")
        reach(app.buttons["Reddet"])
        XCTAssert(row("Ödeme ekranı düzeni, Çalışıyor").waitForExistence(timeout: 10))
        tab("Vega").tap()

        try show("sessionTwo")
        app.buttons["2 oturum seni bekliyor"].tap()
        XCTAssert(row("Ödeme ekranı düzeni, Seni bekliyor").waitForExistence(timeout: 10))
        shoot("\(name)-panel-iki")
        row("Ödeme ekranı düzeni, Seni bekliyor").tap()
        XCTAssert(app.buttons["Yarın sabah, Saat dokuzda"].waitForExistence(timeout: 10))
        try show("sessionSettled")
        XCTAssert(line("Bu istek artık beklemiyor").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Yarın sabah, Saat dokuzda"].exists)
        shoot("\(name)-panel-baska-cihaz")
        try show("sessionAway")
        XCTAssert(line("Deneme bilgisayarı şu an cevap vermiyor").waitForExistence(timeout: 10))
        shoot("\(name)-panel-ulasilamiyor")
        app.buttons["Kapat"].tap()
        XCTAssert(row("Eski yedekler, Seni bekliyor").waitForExistence(timeout: 5))
        try show("newServer")
        try show("talk")
    }

    /// A session opened as a chat: read, written to through a drop, stopped, and decided. The shots carry `VEGA_SHOT_PREFIX`.
    func testSessionChat() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))

        try show("newServer")
        try show("sub")
        openFinishedSession()
        XCTAssert(line("Üç dosya değişti, testlerin hepsi geçti.").waitForExistence(timeout: 10))
        XCTAssert(app.buttons["3 adım · 0:09"].exists)
        sleep(1)
        shoot("\(name)-sohbet")
        app.scrollViews.firstMatch.swipeDown(velocity: .fast)
        app.scrollViews.firstMatch.swipeDown(velocity: .fast)
        sleep(1)
        shoot("\(name)-sohbet-basi")

        tell("Rapora ekle")
        XCTAssert(line("Tamam: Rapora ekle").waitForExistence(timeout: 10))
        XCTAssertEqual(said("Rapora ekle"), 1)

        // Taken, and the line dropped before the phone heard of it.
        tell("kop")
        XCTAssert(line("Tamam: kop").waitForExistence(timeout: 30))
        XCTAssertEqual(said("kop"), 1)

        try show("lineCut")
        XCTAssert(line("Bağlantı yok, son hâli").waitForExistence(timeout: 20))
        tell("sonra")
        XCTAssert(app.staticTexts["Bağlantı gelince gidecek"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-sohbet-baglanti-yok")
        try show("lineBack")
        XCTAssert(line("Tamam: sonra").waitForExistence(timeout: 60))
        XCTAssertEqual(said("sonra"), 1)
        XCTAssertFalse(app.staticTexts["Bağlantı gelince gidecek"].exists)

        tell("olmaz")
        XCTAssert(app.staticTexts["Oturum bu mesajı almadı."].waitForExistence(timeout: 10))
        shoot("\(name)-sohbet-iletilmedi")
        app.buttons["Düzenle"].tap()
        XCTAssertEqual(app.textFields["session-composer"].value as? String, "olmaz")
        app.textFields["session-composer"].typeText(XCUIKeyboardKey.delete.rawValue + XCUIKeyboardKey.delete.rawValue + XCUIKeyboardKey.delete.rawValue + XCUIKeyboardKey.delete.rawValue + XCUIKeyboardKey.delete.rawValue)

        tell("uzun")
        let stop = app.buttons["Oturumu durdur"]
        XCTAssert(stop.waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-sohbet-calisiyor")
        stop.tap()
        XCTAssert(app.staticTexts["Durduruldu"].waitForExistence(timeout: 10))
        XCTAssert(stop.waitForNonExistence(timeout: 5))
        shoot("\(name)-sohbet-durdu")

        leaveSession()

        try show("sessionPermission")
        app.buttons["1 oturum seni bekliyor"].tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        XCTAssert(app.buttons["Reddet"].waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-sohbet-izin")
        reach(app.buttons["Reddet"])
        XCTAssert(app.buttons["Reddet"].waitForNonExistence(timeout: 10))
        leaveSession()

        // Vega's own work opens its session over the talk: a sub-session's step or a card that is one.
        for (scene, label) in [("sub", "Tasarım yardımcısı"), ("subCard", "Sohbeti aç")] {
            try show(scene)
            let work = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
            XCTAssert(work.waitForExistence(timeout: 10), scene)
            sleep(1)
            shoot("\(name)-sohbet-\(scene)")
            work.tap()
            XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10), scene)
            leaveSession()
        }
        try show("talk")
    }

    /// What a session is written with and what waits for it. The shots carry `VEGA_SHOT_PREFIX`.
    func testSessionComposer() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("face-enrolled")
        try show("newServer")
        try show("composer")
        openSessions()
        row("Ödeme ekranı düzeni").tap()

        // Two wait, one of them is deleted, and what stays goes when the turn ends.
        let model = app.buttons["choice-model"], effort = app.buttons["choice-effort"], mode = app.buttons["choice-mode"]
        XCTAssert(model.waitForExistence(timeout: 10))
        for text in ["Önce bunu yap", "Bunu yapma", "Sonra bunu yap"] { tell(text) }
        XCTAssert(app.staticTexts["Sırada 3 mesaj"].waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-yazma-sira")
        let second = app.buttons.matching(identifier: "Sıradan sil").element(boundBy: 1)
        for _ in 0..<4 where !second.isHittable { app.staticTexts["Sırada 3 mesaj"].firstMatch.swipeUp(velocity: .slow) }
        second.tap()
        XCTAssert(app.staticTexts["Sırada 2 mesaj"].waitForExistence(timeout: 10))
        try show("turnEnds")
        XCTAssert(line("Tamam: Sonra bunu yap").waitForExistence(timeout: 20))
        XCTAssertEqual([said("Önce bunu yap"), said("Bunu yapma"), said("Sonra bunu yap")], [1, 0, 1])

        XCTAssertEqual(model.label, "Model: Opus")
        effort.tap()
        app.buttons["Yüksek"].tap()
        XCTAssert(labelled("Düşünme: Yüksek").waitForExistence(timeout: 5))
        model.tap()
        XCTAssert(app.buttons["Haiku"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["GPT"].isEnabled)
        sleep(1)
        shoot("\(name)-yazma-model")
        app.buttons["Haiku"].tap()
        XCTAssert(labelled("Model: Haiku").waitForExistence(timeout: 5))
        XCTAssertFalse(effort.exists)

        let risky = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sormadan çalış'")).firstMatch
        if ProcessInfo.processInfo.environment["VEGA_FACE_ID"] != nil {
            open(mode)
            XCTAssert(risky.waitForExistence(timeout: 5))
            sleep(1)
            shoot("\(name)-yazma-izin")
            risky.tap()
            faceID("nomatch")
            let cancel = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(NSPredicate(format: "label IN {'Vazgeç', 'Cancel', 'İptal'}")).firstMatch
            if cancel.waitForExistence(timeout: 5) { cancel.tap() }
            XCTAssert(app.staticTexts["Face ID onaylanmadı, izin değişmedi."].waitForExistence(timeout: 10))
            XCTAssertEqual(mode.label, "İzin: Her adımda sor")
            shoot("\(name)-yazma-izin-iptal")
            open(mode)
            risky.tap()
            faceID("match")
            XCTAssert(labelled("İzin: Sormadan çalış").waitForExistence(timeout: 15))
        }

        app.buttons["Seçenekler"].tap()
        app.buttons["Hesap: İş"].tap()
        XCTAssert(app.buttons["Ev"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Eski'")).firstMatch.isEnabled)
        sleep(1)
        shoot("\(name)-yazma-hesap")
        app.buttons["Ev"].tap()
        app.buttons["Seçenekler"].tap()
        XCTAssert(app.buttons["Hesap: Ev"].waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()

        // What is written to one session waits there, also over a restart of the app.
        app.textFields["session-composer"].tap()
        app.textFields["session-composer"].typeText("Yarım kalan")
        shoot("\(name)-yazma-secimler")
        leaveSession()
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.terminate()
        app.launch()
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        openSessions()
        row("Ödeme ekranı düzeni").tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.textFields["session-composer"].value as? String, "Yarım kalan")
        try show("fresh")
    }

    /// A new session, its machine asked first or chosen above the list: what it starts with, the errors, and one session for two taps.
    /// The shots carry `VEGA_SHOT_PREFIX`.
    func testNewSession() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("face-enrolled")
        try show("newServer")
        try show("composer")
        openSessions()
        XCTAssert(row("Ödeme ekranı düzeni").waitForExistence(timeout: 10))
        let plus = app.buttons["new-session"].firstMatch
        XCTAssertFalse(plus.exists)
        try show("newSession")
        XCTAssert(plus.waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-yeni-dugme")
        plus.tap()
        XCTAssert(choice(ofMachine: "Ev sunucusu").waitForExistence(timeout: 5))
        XCTAssertFalse(choice(ofMachine: "Oyun bilgisayarı").isEnabled)
        sleep(1)
        shoot("\(name)-yeni-makine-sor")
        choice(ofMachine: "Deneme bilgisayarı").tap()

        let project = app.buttons["new-project"], create = app.buttons["new-create"], account = app.buttons["new-account"], mode = app.buttons["new-mode"]
        XCTAssert(labelled("Proje: Seç").waitForExistence(timeout: 10))
        XCTAssert(labelled("Model: Opus").waitForExistence(timeout: 10))
        XCTAssertFalse(create.isEnabled)
        app.buttons["new-machine"].tap()
        XCTAssert(choice(ofMachine: "Oyun bilgisayarı").waitForExistence(timeout: 5))
        XCTAssertFalse(choice(ofMachine: "Oyun bilgisayarı").isEnabled)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Deneme bilgisayarı' AND NOT identifier BEGINSWITH 'machine-'")).allElementsBoundByIndex.first { $0.isHittable }?.tap()
        project.tap()
        XCTAssert(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'magaza'")).firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-yeni-proje")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'magaza'")).firstMatch.tap()
        XCTAssert(labelled("Proje: magaza").waitForExistence(timeout: 5))
        XCTAssert(app.switches["new-separate"].waitForExistence(timeout: 5))

        if ProcessInfo.processInfo.environment["VEGA_FACE_ID"] != nil {
            let risky = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sormadan çalış'")).firstMatch
            reveal(mode)
            mode.tap()
            XCTAssert(risky.waitForExistence(timeout: 5))
            risky.tap()
            faceID("nomatch")
            let cancel = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(NSPredicate(format: "label IN {'Vazgeç', 'Cancel', 'İptal'}")).firstMatch
            if cancel.waitForExistence(timeout: 5) { cancel.tap() }
            XCTAssert(app.staticTexts["new-problem"].waitForExistence(timeout: 10))
            XCTAssertEqual(mode.label, "İzin: Her adımda sor")
        }
        reveal(account)
        account.tap()
        app.buttons["Ev"].tap()
        XCTAssert(labelled("Hesap: Ev").waitForExistence(timeout: 5))

        let text = app.descendants(matching: .any).matching(identifier: "new-message").firstMatch
        text.tap()
        text.typeText("Kargo ekranını düzelt")
        sleep(1)
        shoot("\(name)-yeni-oturum")
        create.doubleTap()
        XCTAssert(line("Tamam: Kargo ekranını düzelt").waitForExistence(timeout: 20))
        XCTAssertEqual(said("Kargo ekranını düzelt"), 1)
        XCTAssertEqual(app.buttons["choice-model"].label, "Model: Opus")
        sleep(1)
        shoot("\(name)-yeni-acildi")
        app.buttons["Seçenekler"].tap()
        XCTAssert(app.buttons["Hesap: Ev"].waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        leaveSession()
        openSessions()
        XCTAssert(row("Yeni oturum 1").waitForExistence(timeout: 10))
        XCTAssertFalse(row("Yeni oturum 2").exists)

        // The next one starts with what the last one had, on the machine chosen above the list.
        app.buttons["machine-a"].tap()
        plus.tap()
        XCTAssert(labelled("Proje: magaza").waitForExistence(timeout: 10))
        XCTAssert(labelled("Hesap: Ev").waitForExistence(timeout: 10))
        XCTAssert(labelled("Makine: Deneme bilgisayarı").exists)
        app.buttons["Kapat"].firstMatch.tap()
        XCTAssert(app.buttons["machine-b"].waitForExistence(timeout: 5))
        app.buttons["machine-b"].tap()
        plus.tap()
        XCTAssert(labelled("Makine: Ev sunucusu").waitForExistence(timeout: 10))
        try show("fresh")
    }

    /// Large text puts the last rows of the sheet under its message.
    private func reveal(_ element: XCUIElement) {
        for _ in 0..<5 where !element.isHittable { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
    }

    private func labelled(_ label: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }

    /// Large text puts a choice beside the screen.
    private func open(_ choice: XCUIElement) {
        for _ in 0..<4 where !choice.isHittable { app.buttons["choice-model"].swipeLeft(velocity: .slow) }
        choice.tap()
    }

    /// Every session of every machine from the menu and the second tab, and what is done to one from its line.
    /// The shots carry `VEGA_SHOT_PREFIX`.
    func testSessionList() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("sessions")
        XCTAssert(tab("Vega").isSelected)
        XCTAssertLessThan(tab("Oturumlar").frame.midX, tab("Vega").frame.midX)
        XCTAssertLessThan(tab("Vega").frame.midX, tab("Ayarlar").frame.midX)
        shoot("\(name)-menu-vega")
        openSessions()
        XCTAssert(row("Ödeme ekranı düzeni").waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-menu-oturumlar")
        // The sub-sessions stand with the one they belong to.
        XCTAssertFalse(row("Tasarım yardımcısı").exists)
        XCTAssert(row("Ödeme ekranı düzeni, Çalışıyor, 1 alt iş sürüyor, Deneme bilgisayarı").exists)
        let away = app.buttons["machine-c"], others = row("Ödeme ekranı düzeni")
        XCTAssertEqual(away.label, "Oyun bilgisayarı, kapalı")
        for _ in 0..<4 where !away.isHittable { app.buttons["machine-a"].swipeLeft(velocity: .slow) }
        away.tap()
        XCTAssert(line("Ulaşılamıyor, son liste").waitForExistence(timeout: 5))
        XCTAssertFalse(others.exists)
        sleep(1)
        shoot("\(name)-menu-ulasilamayan")
        // The choice outlives the app.
        app.terminate()
        app.launch()
        tab("Oturumlar").tap()
        XCTAssert(line("Ulaşılamıyor, son liste").waitForExistence(timeout: 20))
        for _ in 0..<4 where !app.buttons["machine-all"].isHittable { away.swipeRight(velocity: .slow) }
        app.buttons["machine-all"].tap()
        XCTAssert(others.waitForExistence(timeout: 5))

        let search = app.textFields["session-search"]
        app.buttons["open-search"].tap()
        XCTAssert(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("fatura")
        let bill = row("Fatura şablonu")
        XCTAssert(bill.waitForExistence(timeout: 5))
        XCTAssertFalse(row("Kargo takibi").exists)
        shoot("\(name)-menu-arama")
        XCTAssertFalse(tab("Vega").exists && tab("Vega").isHittable)

        bill.press(forDuration: 1.2)
        XCTAssert(app.buttons["Yeniden adlandır"].waitForExistence(timeout: 5))
        shoot("\(name)-menu-uzun-basma")
        app.buttons["Yeniden adlandır"].tap()
        let field = app.alerts.textFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 5))
        field.typeText(" son")
        app.alerts.buttons["Kaydet"].tap()
        let renamed = row("Fatura şablonu son")
        XCTAssert(renamed.waitForExistence(timeout: 5))
        renamed.press(forDuration: 1.2)
        app.buttons["Okunmadı yap"].tap()
        wait(for: [expectation(for: NSPredicate(format: "value CONTAINS 'Okunmadı'"), evaluatedWith: renamed)], timeout: 5)
        renamed.swipeLeft()
        XCTAssert(app.buttons["Arşivle"].waitForExistence(timeout: 5))
        shoot("\(name)-menu-kaydirma")
        app.buttons["Bildirimleri sustur"].tap()
        wait(for: [expectation(for: NSPredicate(format: "value CONTAINS 'Susturuldu'"), evaluatedWith: renamed)], timeout: 5)

        renamed.press(forDuration: 1.2)
        app.buttons["Sil"].tap()
        let question = app.alerts["Oturum silinsin mi?"]
        XCTAssert(question.waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-menu-silme")
        question.buttons["Vazgeç"].tap()
        XCTAssert(renamed.waitForExistence(timeout: 5))
        renamed.press(forDuration: 1.2)
        app.buttons["Sil"].tap()
        question.buttons["Sil"].tap()
        XCTAssert(renamed.waitForNonExistence(timeout: 5))
        app.buttons["Aramayı temizle"].tap()
        search.tap()
        search.typeText("giriş\n")
        let signIn = row("Giriş ekranı")
        scroll(to: signIn)
        signIn.swipeLeft()
        app.buttons["Arşivle"].tap()
        XCTAssert(signIn.waitForNonExistence(timeout: 5))
        app.buttons["open-search"].tap()
        XCTAssert(search.waitForNonExistence(timeout: 5))

        // Two taps lead from inside a session to one of another machine.
        tab("Vega").tap()
        app.buttons["1 oturum seni bekliyor"].tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        openMenu()
        shoot("\(name)-menu-sol")
        let elsewhere = app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kargo takibi' AND label CONTAINS 'Ev sunucusu'")).firstMatch
        scroll(to: elsewhere)
        elsewhere.tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Son oturumlar"].exists)
        sleep(1)
        shoot("\(name)-menu-gecis")

        // A finished sub-session is reached from the session it belongs to.
        openMenu()
        row("Ödeme ekranı düzeni").tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        app.buttons["Seçenekler"].tap()
        app.buttons["Alt oturumlar"].tap()
        XCTAssert(app.buttons["Test yardımcısı"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-menu-alt-oturumlar")
        app.buttons["Test yardımcısı"].tap()
        XCTAssert(app.staticTexts["Test yardımcısı"].waitForExistence(timeout: 10))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(app.staticTexts["Ödeme ekranı düzeni"].waitForExistence(timeout: 10))

        openMenu()
        app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Ödeme ekranı düzeni'")).firstMatch.press(forDuration: 1.2)
        app.buttons["Vega'ya sor"].tap()
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 5))
        XCTAssert((app.textFields["composer"].value as? String)?.contains("Ödeme ekranı düzeni") == true)
        sleep(1)
        shoot("\(name)-menu-vegaya-sor")
        openSettings()
        sleep(1)
        shoot("\(name)-ayarlar")

        // The stored list is there before the computer answers.
        try show("sessions")
        app.terminate()
        app.launch()
        openSessions()
        let stored = row("Kargo takibi")
        scroll(to: stored)
        XCTAssert(stored.exists)
    }

    /// The menu follows a finger from the edge, and what scrolls sideways keeps its own.
    func testMenuPull() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("sub")
        let menu = app.staticTexts["Son oturumlar"]
        pull(from: 0.0)
        XCTAssert(menu.waitForExistence(timeout: 3))
        app.collectionViews.firstMatch.swipeLeft()
        XCTAssert(menu.waitForNonExistence(timeout: 3))
        openFinishedSession()
        XCTAssert(line("Üç dosya değişti, testlerin hepsi geçti.").waitForExistence(timeout: 10))
        pull(from: 0.3)
        XCTAssertFalse(menu.waitForExistence(timeout: 2))
        find(app.buttons["3 adım · 0:09"])
        find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'OdemeEkrani.swift farkı'")).firstMatch)
        XCTAssert(app.navigationBars["OdemeEkrani.swift"].waitForExistence(timeout: 5))
        app.scrollViews.firstMatch.swipeLeft()
        pull(from: 0.2)
        XCTAssertFalse(menu.waitForExistence(timeout: 2))
        XCTAssert(app.navigationBars["OdemeEkrani.swift"].exists)
        app.buttons["Kapat"].tap()
        pull(from: 0.0)
        XCTAssert(menu.waitForExistence(timeout: 3))
        app.collectionViews.firstMatch.swipeLeft()
        XCTAssert(menu.waitForNonExistence(timeout: 3))

        // From a sub-session the same pull goes back.
        find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Tasarım yardımcısı'")).firstMatch)
        XCTAssert(line("Altı puntoda karar kıldım.").waitForExistence(timeout: 10))
        pull(from: 0.0)
        XCTAssert(line("Üç dosya değişti, testlerin hepsi geçti.").waitForExistence(timeout: 10))
        XCTAssertFalse(menu.exists)
    }

    /// The call goes on while the menu and a session are opened, and its mark leads back to it.
    func testCallGoesOn() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        continueAfterFailure = false
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("sessions")
        call()
        try show("speaking")
        openMenu()
        sleep(1)
        shoot("\(name)-ses-menu")
        row("Ödeme ekranı düzeni").tap()
        XCTAssert(app.textFields["session-composer"].waitForExistence(timeout: 10))
        let mark = app.buttons["Vega dinliyor"]
        XCTAssert(mark.waitForExistence(timeout: 5))
        sleep(5)
        shoot("\(name)-ses-oturum")
        mark.tap()
        XCTAssert(app.buttons["Görüşmeyi bitir"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Ekle"].exists)
        app.buttons["Seçenekler"].tap()
        XCTAssert(app.buttons["Yapıştır"].waitForExistence(timeout: 5))
        shoot("\(name)-ses-ekle")
        UIPasteboard.general.image = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) }
        app.buttons["Yapıştır"].tap()
        let consent = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(NSPredicate(format: "label IN {'Yapıştırmaya İzin Ver', 'Allow Paste'}")).firstMatch
        if consent.waitForExistence(timeout: 5) { consent.tap() }
        let send = app.buttons["Gönder"]
        XCTAssert(send.waitForExistence(timeout: 10))
        sleep(2)
        shoot("\(name)-ses-dosya")
        send.tap()
        XCTAssert(send.waitForNonExistence(timeout: 10))
        app.buttons["Görüşmeyi bitir"].tap()
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 5))
        // Which voice speaks stands in the settings alone.
        try show("otherVoice")
        XCTAssertFalse(line("Konuşma: yedek ses").waitForExistence(timeout: 2))
        tab("Ayarlar").tap()
        scroll(to: line("Konuşma: yedek ses"))
        XCTAssert(line("Konuşma: yedek ses").exists)
        shoot("\(name)-ses-ayarlar")
    }

    /// 330 and 953 sessions of two machines: what waits and runs is in sight at once, and the rest is scrolled for as long
    /// as a hang recording needs. The shots carry `VEGA_SHOT_PREFIX`.
    func testLongSessionList() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("composer")
        try show("manySessions")
        openSessions()
        // What waits comes first, and at the largest text it fills the screen.
        XCTAssert(row("Haftalık rapor").waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-uzun-liste")
        let list = app.collectionViews.firstMatch
        if name.contains("buyuk") {
            list.swipeUp(velocity: .slow)
            sleep(1)
            shoot("\(name)-uzun-liste-alt")
            return
        }
        XCTAssert(line("Seni bekleyen").isHittable)
        XCTAssert(line("Çalışıyor").isHittable)
        let older = app.buttons["older-sessions"]
        for _ in 0..<4 {
            for _ in 0..<40 where !older.exists || isBehindTabBar(older) { list.swipeUp(velocity: .fast) }
            older.tap()
        }
        shoot("\(name)-uzun-liste-eski")
        for _ in 0..<30 where !row("Ödeme ekranı düzeni").exists { list.swipeDown(velocity: .fast) }
        XCTAssert(row("Ödeme ekranı düzeni").waitForExistence(timeout: 5))
    }

    /// A session of 1,000 messages, read back to its first one and forward again.
    func testLongSession() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("thousand")
        openFinishedSession()
        XCTAssert(line("Mesaj 1000.").waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-bin-son")
        let chat = app.scrollViews.firstMatch
        try show("olderFails")
        let again = app.buttons["Eski mesajları yeniden dene"]
        for _ in 0..<30 where !again.exists { chat.swipeDown(velocity: .fast) }
        XCTAssert(again.waitForExistence(timeout: 5))
        // Behind the title a button still counts as hittable, but the title takes the tap.
        let title = app.navigationBars.firstMatch
        for _ in 0..<10 where !again.isHittable || again.frame.minY < title.frame.maxY { chat.swipeDown(velocity: .slow) }
        shoot("\(name)-bin-okunamadi")
        let last = try XCTUnwrap(messagesOnScreen(chat).max())
        again.tap()
        XCTAssert(again.waitForNonExistence(timeout: 5))
        sleep(1)
        // Pages come in at rest and in a fling; neither may carry the screen a page further.
        var seen = try messagesOnScreen(chat)
        XCTAssert(seen.contains(last), "\(last) left the screen, which shows \(seen)")
        for _ in 0..<12 {
            chat.swipeDown(velocity: .fast)
            let next = try messagesOnScreen(chat)
            // In the largest text one long answer can fill the screen, and no message shows its number.
            guard let from = seen.first, let to = next.first else { continue }
            XCTAssertLessThan(from - to, 25, "a fling went from \(seen) to \(next)")
            seen = next
        }
        let first = line("Sen: Mesaj 1.")
        for _ in 0..<400 where !(first.exists && first.isHittable) { chat.swipeDown(velocity: XCUIGestureVelocity(6000)) }
        XCTAssert(first.isHittable)
        XCTAssertFalse(line("Daha eski mesajlar").exists)
        sleep(1)
        shoot("\(name)-bin-bas")
        app.buttons["En son mesaja in"].tap()
        XCTAssert(line("Mesaj 1000.").waitForExistence(timeout: 10))
        sleep(1)
        XCTAssert(line("Mesaj 1000.").isHittable)
        shoot("\(name)-bin-geri")
    }

    private func pull(from x: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.45))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 260, dy: 0)))
        sleep(1)
    }

    /// What a session did: its steps, what they changed and printed, its pictures, a sub-session and an answer while it is
    /// written, also through a drop. The shots carry `VEGA_SHOT_PREFIX`.
    func testSessionSteps() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        let name = ProcessInfo.processInfo.environment["VEGA_SHOT_PREFIX"] ?? "acik"
        if name.contains("buyuk") { app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] }
        continueAfterFailure = false
        XCUIDevice.shared.appearance = name.contains("koyu") ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("sub")
        openFinishedSession()
        XCTAssert(line("Üç dosya değişti, testlerin hepsi geçti.").waitForExistence(timeout: 10))
        let picture = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Resim: '")).firstMatch
        XCTAssert(picture.waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-adim-kapali")
        picture.tap()
        XCTAssert(app.buttons["Kapat"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-adim-gorsel")
        app.buttons["Kapat"].tap()

        // Finished work is one line until it is tapped.
        let output = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Testleri çalıştırdı'")).firstMatch
        XCTAssertFalse(output.exists)
        find(app.buttons["3 adım · 0:09"])
        XCTAssert(output.waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-adim-acik")
        find(output)
        let text = app.textViews["step-output"]
        XCTAssert(text.waitForExistence(timeout: 5))
        let more = app.buttons["Devamını yükle"]
        XCTAssert(more.waitForExistence(timeout: 10))
        let first = (text.value as? String)?.count ?? 0
        XCTAssertLessThan(first, 65_536)
        shoot("\(name)-adim-cikti")
        more.tap()
        wait(for: [expectation(for: NSPredicate { _, _ in (text.value as? String)?.count ?? 0 > first }, evaluatedWith: nil)], timeout: 10)
        app.buttons["Kapat"].tap()

        find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'OdemeEkrani.swift farkı'")).firstMatch)
        XCTAssert(app.navigationBars["OdemeEkrani.swift"].waitForExistence(timeout: 5))
        sleep(1)
        shoot("\(name)-adim-fark")
        app.scrollViews.firstMatch.swipeLeft()
        sleep(1)
        shoot("\(name)-adim-fark-sag")
        app.buttons["Kapat"].tap()

        // Back from a sub-session leads to the session it belongs to.
        let child = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Tasarım yardımcısı'")).firstMatch
        find(child)
        XCTAssert(line("Altı puntoda karar kıldım.").waitForExistence(timeout: 10))
        sleep(1)
        shoot("\(name)-adim-alt-oturum")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssert(line("Üç dosya değişti, testlerin hepsi geçti.").waitForExistence(timeout: 10))

        // The answer shows while it is written, and its running step without a tap.
        tell("akan")
        app.scrollViews.firstMatch.swipeDown(velocity: .slow)
        let running = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Testleri çalıştırıyor'")).firstMatch
        XCTAssert(running.waitForExistence(timeout: 5))
        shoot("\(name)-adim-calisiyor")
        XCTAssert(line("Akan cevap: kelime1").waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'kelime80'")).firstMatch.exists)
        shoot("\(name)-adim-akan")
        try show("lineCut")
        sleep(3)
        try show("lineBack")
        let whole = "Akan cevap: " + (1...80).map { "kelime\($0)" }.joined(separator: " ")
        let answer = line("Akan cevap: ")
        wait(for: [expectation(for: NSPredicate { _, _ in answer.exists && answer.label == whole }, evaluatedWith: nil)], timeout: 40)
        XCTAssert(app.buttons["Oturumu durdur"].waitForNonExistence(timeout: 10))
        XCTAssertFalse(running.exists)
        sleep(1)
        shoot("\(name)-adim-bitti")
    }

    /// Taps what may be above or below the screen, or behind the field.
    private func find(_ element: XCUIElement) {
        let chat = app.scrollViews.firstMatch
        let (top, bottom) = (app.navigationBars.firstMatch.frame.maxY, app.textFields["session-composer"].frame.minY - 12)
        func isInView() -> Bool { element.exists && element.frame.minY >= top && element.frame.minY + 30 <= bottom }
        for _ in 0..<12 where !isInView() {
            if element.exists, element.frame.minY < top { chat.swipeDown(velocity: .slow) } else { chat.swipeUp(velocity: .slow) }
        }
        element.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: min(16, element.frame.height / 2))).tap()
    }

    private func tell(_ text: String) {
        app.textFields["session-composer"].tap()
        app.textFields["session-composer"].typeText(text)
        app.buttons["Gönder"].tap()
    }

    private func said(_ text: String) -> Int {
        app.staticTexts.matching(NSPredicate(format: "label == %@", "Sen: \(text)")).count
    }

    private func reach(_ button: XCUIElement) {
        for _ in 0..<6 where !button.isHittable { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        button.tap()
    }

    /// The scripted host listens for this and shows the face to the simulator.
    private func faceID(_ result: String) {
        sleep(2)
        try? show("face-\(result)")
    }

    /// The whole way from a question to its spoken result; the test's screen recording shows the transitions.
    func testStory() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)
        try show("empty")
        call()
        try show("story")
        sleep(30)
        shoot("sonuc")
        app.buttons["Görüşmeyi bitir"].tap()
    }

    /// Run it on a simulator set to dark: `simctl ui <device> appearance dark`.
    func testDark() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        for (scene, name) in [("sub", "koyu-alt-oturum"), ("waiting", "koyu-seni-bekliyor"), ("done", "koyu-bitti")] {
            try show(scene)
            shoot(name)
        }
        app.textFields["composer"].tap()
        app.textFields["composer"].typeText("Yarın saat dokuzda hatırlat")
        sleep(1)
        shoot("koyu-yazi-alani")
    }

    func testLargeText() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("work")
        app.scrollViews.firstMatch.swipeDown()
        app.scrollViews.firstMatch.swipeUp()
        sleep(1)
        try show("sub")
        sleep(2)
        let lastStep = app.scrollViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Testleri çalıştırıyor'")).firstMatch
        let notice = line("Türkçe dikte indiriliyor")
        shoot("buyuk-son-adim")
        XCTAssert(lastStep.exists)
        XCTAssertLessThanOrEqual(lastStep.frame.maxY, (notice.exists ? notice : app.textFields["composer"]).frame.minY)
        try show("waiting")
        sleep(3)
        shoot("buyuk-soru")
        let answer = app.buttons["Yanıtla"]
        XCTAssert(answer.exists)
        XCTAssertLessThanOrEqual(answer.frame.maxY, (notice.exists ? notice : app.textFields["composer"]).frame.minY)
        for (scene, name) in [("sub", "buyuk-alt-oturum"), ("waiting", "buyuk-seni-bekliyor"), ("done", "buyuk-bitti")] {
            try show(scene)
            shoot(name)
        }
    }

    private func call() {
        let download = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Türkçe dikte indiriliyor'")).firstMatch
        XCTAssert(download.waitForNonExistence(timeout: 240))
        app.buttons["Vega ile konuş"].tap()
        let end = app.buttons["Görüşmeyi bitir"]
        for _ in 0..<10 where !end.exists { allow() }
        XCTAssert(end.waitForExistence(timeout: 20))
    }

    /// The cube of a call, a button whose value holds what Vega does.
    private func cube(says words: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier IN {'call-cube', 'desk-status'} AND value CONTAINS %@", words)).firstMatch
    }

    private func show(_ scene: String) throws {
        let port = ProcessInfo.processInfo.environment["VEGA_HOST_PORT"] ?? "3104"
        let url = try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/scene/\(scene)"))
        // The first request of a simulator that just started can hang for good; the next one gets through.
        for attempt in 1...3 {
            let done = expectation(description: scene)
            URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 10)) { _, _, error in
                if error == nil { done.fulfill() }
            }.resume()
            if XCTWaiter().wait(for: [done], timeout: 12) == .completed { break }
            if attempt == 3 { XCTFail("The scripted computer did not show \(scene)") }
        }
        usleep(1_200_000)
    }

    private func allow() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for _ in 0..<2 {
            let button = springboard.alerts.buttons.matching(NSPredicate(format: "label IN {'İzin Ver', 'Allow', 'Tamam', 'OK'}")).firstMatch
            guard button.waitForExistence(timeout: 3) else { return }
            button.tap()
        }
    }

    private func pair(_ link: String) {
        try? show("fresh")
        // The first launch asks about notices, over the pairing page.
        allow()
        let field = app.textFields["pairing-link"]
        if !field.waitForExistence(timeout: 5) { unpair() }
        XCTAssert(field.waitForExistence(timeout: 5))
        shoot("eslestirme")
        // At the largest text the field starts below the screen.
        for _ in 0..<4 where field.frame.maxY > app.frame.maxY - 60 { app.swipeUp() }
        // The sheet that unpaired may still be closing and take the first tap, and a cold simulator can
        // show the keyboard and drop it again: it counts once it is still there a moment later.
        let keyboard = app.keyboards.firstMatch
        for _ in 0..<6 {
            field.tap()
            if keyboard.waitForExistence(timeout: 5) {
                sleep(2)
                if keyboard.exists { break }
            }
        }
        XCTAssert(keyboard.exists)
        field.typeText(link + "\n")
        // On a busy Mac the first request of a cold app can outlast the app's 1.5 s look for the host.
        for _ in 0..<3 {
            guard line("Bilgisayara ulaşılamadı").waitForExistence(timeout: 6) else { break }
            app.buttons["Bağlan"].tap()
        }
    }

    /// The Keychain outlives a deleted app, so an earlier run may have left its computer.
    private func unpair() {
        openSettings()
        let remove = app.buttons["Eşleştirmeyi kaldır"]
        // At the largest text it is made only when the list comes near its end.
        for _ in 0..<8 where !remove.exists || !remove.isHittable { app.swipeUp() }
        remove.tap()
        XCTAssert(app.staticTexts["Bu bilgisayarın eşleştirmesi kaldırılsın mı?"].waitForExistence(timeout: 5))
        app.buttons["Eşleştirmeyi kaldır"].firstMatch.tap()
    }

    /// Touching the page that is already shown leads back to its start, as with the system's tab bar.
    func testTouchingAPageAgain() throws {
        guard let link = ProcessInfo.processInfo.environment["VEGA_PAIRING_LINK"] else { throw XCTSkip("no scripted host") }
        continueAfterFailure = false
        app.launch()
        pair(link)
        XCTAssert(app.staticTexts["Deneme bilgisayarı"].waitForExistence(timeout: 20))
        try show("newServer")
        try show("long")
        let first = line("Vega: Satır 1.")
        XCTAssert(line("Vega: Satır 200.").waitForExistence(timeout: 10))
        // At its end the chat follows the talk and stays there. Only one that was scrolled goes to its start.
        for _ in 0..<3 { app.swipeDown(velocity: .fast) }
        XCTAssertFalse(first.exists && first.isHittable)
        tab("Vega").tap()
        sleep(3)
        XCTAssert(first.isHittable)
        try show("manySessions")
        openSessions()
        let list = app.collectionViews.firstMatch
        XCTAssert(list.waitForExistence(timeout: 10))
        let top = list.cells.firstMatch.label, place = list.cells.firstMatch.frame.minY
        list.swipeUp(velocity: .fast)
        list.swipeUp(velocity: .fast)
        tab("Oturumlar").tap()
        sleep(2)
        XCTAssertEqual(list.cells.firstMatch.label, top)
        XCTAssertEqual(list.cells.firstMatch.frame.minY, place, accuracy: 1)
    }

    private func tab(_ name: String) -> XCUIElement { homeBar.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch }

    private var homeBar: XCUIElement { app.descendants(matching: .any).matching(identifier: "home-bar").firstMatch }

    /// Every machine's sessions; the machine an earlier test chose is remembered.
    private func openSessions() {
        tab("Oturumlar").tap()
        let all = app.buttons["machine-all"]
        if all.waitForExistence(timeout: 5), !all.isSelected { all.tap() }
    }

    /// A machine in an open menu, not its button above the list behind it.
    private func choice(ofMachine name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND NOT identifier BEGINSWITH 'machine-'", name)).firstMatch
    }

    private func openMenu() {
        app.buttons["Menü"].firstMatch.tap()
        XCTAssert(app.staticTexts["Son oturumlar"].waitForExistence(timeout: 5))
        sleep(1)
    }

    private func openSettings() {
        tab("Ayarlar").tap()
        XCTAssert(app.staticTexts["Ayarlar"].waitForExistence(timeout: 5))
    }

    /// The menu's first line is Vega's own talk.
    private func leaveSession() {
        openMenu()
        app.collectionViews.buttons.firstMatch.tap()
        XCTAssert(app.textFields["session-composer"].waitForNonExistence(timeout: 5))
        XCTAssert(app.textFields["composer"].waitForExistence(timeout: 5))
    }

    /// Large text puts a line below the screen, where the list has not made it yet.
    private func scroll(to line: XCUIElement) {
        for _ in 0..<6 where !line.waitForExistence(timeout: 2) || !line.isHittable || isBehindTabBar(line) { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
    }

    /// `isHittable` stays true for a row behind the glass tab bar, and the tap then lands on the bar.
    private func isBehindTabBar(_ line: XCUIElement) -> Bool {
        homeBar.exists && line.frame.maxY > homeBar.frame.minY
    }

    private func openFinishedSession() {
        openSessions()
        let session = row("Rapor şablonu")
        scroll(to: session)
        session.tap()
    }

    private func write(_ text: String) {
        app.textFields["composer"].tap()
        app.textFields["composer"].typeText(text)
        app.buttons["Gönder"].tap()
    }

    private func line(_ start: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    /// The numbers of the messages of the scene `thousand` that are seen now.
    private func messagesOnScreen(_ list: XCUIElement) throws -> [Int] {
        let frame = list.frame
        func numbers(_ part: any XCUIElementSnapshot) -> [Int] {
            let name = part.label.replacing("Sen: ", with: "", maxReplacements: 1)
            let own = part.frame.intersects(frame) && name.hasPrefix("Mesaj ") ? Int(name.dropFirst(6).prefix { $0.isNumber }) : nil
            return [own].compactMap { $0 } + part.children.flatMap(numbers)
        }
        return Set(numbers(try list.snapshot())).sorted()
    }

    private func shoot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
