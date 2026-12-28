import SwiftUI
import Testing
import UIKit
@testable import Vega

/// What is read stays where it is when older messages come in above it.
@MainActor @Suite(.serialized)
struct SessionScrollTests {
    private static func messages(_ numbers: ClosedRange<Int>) -> String {
        "[" + numbers.map { #"{"id":"m\#($0)","role":"user","at":1,"text":"Mesaj \#($0). \#(String(repeating: "Bunu da düzelt. ", count: $0 % 17))"}"# }.joined(separator: ",") + "]"
    }

    private func scrollView(in view: UIView) -> UIScrollView? {
        if let found = view as? UIScrollView, found.bounds.height > 400 { return found }
        return view.subviews.lazy.compactMap(scrollView).first
    }

    @Test(arguments: [CGFloat(0), 40]) func olderMessagesLeaveWhatIsReadInPlace(step: CGFloat) async throws {
        let send: (ClientMessage) -> Bool = { _ in true }
        let chat = SessionChat(place: SessionPlace(hostId: "h", sessionId: "s"), row: nil, approval: Approval(identify: { _ in .confirmed }, isOnScreen: { true }), outbox: SessionOutbox(send: send), store: StoredChats(folder: .temporaryDirectory.appending(path: UUID().uuidString)), send: send)
        guard case .session(let detail)? = ServerMessage(#"{"type":"session","hostId":"h","sessionId":"s","title":"Rapor","status":"done","pending":null,"lines":[],"messages":\#(Self.messages(91...120)),"hasOlder":true,"older":"90"}"#) else { throw CancellationError() }
        chat.receive(detail)
        let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.rootViewController = UIHostingController(rootView: SessionChatScreen(chat: chat, conversation: Conversation(host: PairedHost(label: "Deneme", addresses: [], token: "")), onMenu: nil))
        window.windowLevel = .alert + 1
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(500))
        let list = try #require(scrollView(in: window))
        var fromEnd: CGFloat { list.contentSize.height - list.contentOffset.y }
        list.contentOffset.y = 300
        try await Task.sleep(for: .milliseconds(100))
        for end in [90, 60, 30] {
            chat.loadOlder()
            let rest = end > 30 ? #","hasOlder":true,"older":"\#(end - 30)""# : #","hasOlder":false"#
            guard case .sessionOlder(let answer)? = ServerMessage(#"{"type":"session.older","hostId":"h","sessionId":"s","from":"\#(end)","ok":true,"messages":\#(Self.messages(end - 29...end))\#(rest)}"#) else { throw CancellationError() }
            let height = list.contentSize.height
            var expected = fromEnd
            chat.receive(answer)
            for _ in 0..<20 {
                try await Task.sleep(for: .milliseconds(16))
                #expect(abs(fromEnd - expected) < 2, "page before \(end)")
                expected = fromEnd + step
                list.contentOffset.y -= step
            }
            #expect(list.contentSize.height > height + 500)
        }
        #expect(chat.older.flatMap(\.messages).count == 90)
    }
}
