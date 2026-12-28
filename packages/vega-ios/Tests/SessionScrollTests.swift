import SwiftUI
import Testing
import UIKit
@testable import Vega

/// What is read stays where it is when older messages come in above it.
@MainActor @Suite(.serialized)
struct SessionScrollTests {
    /// A session on the screen whose machine is this test.
    @MainActor private final class Shown {
        let chat: SessionChat
        let list: UIScrollView
        private let window: UIWindow

        init(_ shown: ClosedRange<Int>) async throws {
            let send: (ClientMessage) -> Bool = { _ in true }
            chat = SessionChat(place: SessionPlace(hostId: "h", sessionId: "s"), row: nil, approval: Approval(identify: { _ in .confirmed }, isOnScreen: { true }), outbox: SessionOutbox(send: send), store: StoredChats(folder: .temporaryDirectory.appending(path: UUID().uuidString)), send: send)
            guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"s","title":"Rapor","status":"done","pending":null,"lines":[],"messages":\#(Self.messages(shown)),"hasOlder":true,"older":"\#(shown.lowerBound - 1)"}"#) else { throw CancellationError() }
            chat.receive(detail)
            window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
            window.rootViewController = UIHostingController(rootView: SessionChatScreen(chat: chat, conversation: Conversation(host: PairedHost(label: "Deneme", addresses: [], token: "")), onMenu: nil))
            window.windowLevel = .alert + 1
            window.makeKeyAndVisible()
            try await Task.sleep(for: .milliseconds(500))
            list = try #require(Self.scrollView(in: window))
        }

        var fromEnd: CGFloat { list.contentSize.height - list.contentOffset.y }
        /// The place of a list that shows its end, or all of itself.
        var end: CGFloat { max(-list.adjustedContentInset.top, list.contentSize.height - list.bounds.height + list.adjustedContentInset.bottom) }

        func receivePage(before end: Int) throws {
            chat.loadOlder()
            let rest = end > 30 ? #","hasOlder":true,"older":"\#(end - 30)""# : #","hasOlder":false"#
            guard case .sessionOlder(let answer)? = ServerMessage(#"{"type":"session.older","hostId":"h","sessionId":"s","from":"\#(end)","ok":true,"messages":\#(Self.messages(max(1, end - 29)...end))\#(rest)}"#) else { throw CancellationError() }
            chat.receive(answer)
        }

        func close() { window.isHidden = true }

        private static func messages(_ numbers: ClosedRange<Int>) -> String {
            "[" + numbers.map { #"{"id":"m\#($0)","role":"user","at":1,"text":"Mesaj \#($0). \#(String(repeating: "Bunu da düzelt. ", count: $0 % 17))"}"# }.joined(separator: ",") + "]"
        }

        private static func scrollView(in view: UIView) -> UIScrollView? {
            if let found = view as? UIScrollView, found.bounds.height > 400 { return found }
            return view.subviews.lazy.compactMap(scrollView).first
        }
    }

    @Test(arguments: [CGFloat(0), 40]) func olderMessagesLeaveWhatIsReadInPlace(step: CGFloat) async throws {
        let shown = try await Shown(91...120)
        defer { shown.close() }
        shown.list.contentOffset.y = 300
        try await Task.sleep(for: .milliseconds(100))
        for end in [90, 60, 30] {
            let height = shown.list.contentSize.height
            var expected = shown.fromEnd
            try shown.receivePage(before: end)
            for _ in 0..<20 {
                try await Task.sleep(for: .milliseconds(16))
                #expect(abs(shown.fromEnd - expected) < 2, "page before \(end)")
                expected = shown.fromEnd + step
                shown.list.contentOffset.y -= step
            }
            #expect(shown.list.contentSize.height > height + 500)
        }
        #expect(shown.chat.older.flatMap(\.messages).count == 90)
    }

    /// At the end of a session the list holds its end itself. A last page shorter than the screen is at its start as well.
    @Test(arguments: [119, 91]) func olderMessagesLeaveTheEndAtTheEnd(first: Int) async throws {
        let shown = try await Shown(first...120)
        defer { shown.close() }
        #expect((shown.list.contentSize.height < shown.list.bounds.height) == (first == 119))
        for page in 1...3 {
            let height = shown.list.contentSize.height
            try shown.receivePage(before: first - 1 - 30 * (page - 1))
            for _ in 0..<20 {
                try await Task.sleep(for: .milliseconds(16))
                #expect(abs(shown.list.contentOffset.y - shown.end) < 2, "page \(page)")
            }
            #expect(shown.list.contentSize.height > height + 500)
        }
    }
}
