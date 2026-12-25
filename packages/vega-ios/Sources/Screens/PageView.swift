import SwiftUI
import UIKit
import WebKit

/// The desktop chat's page document around an empty slot, made by scripts/build-page-templates.ts.
enum PageTemplate {
    private static let slot = "<!--openchamber-page-->"
    private static let light = load("page-light")
    private static let dark = load("page-dark")

    static func document(html: String, dark isDark: Bool) -> String {
        (isDark ? dark : light).replacingOccurrences(of: slot, with: html)
    }

    /// Stands where a picture could not be fetched.
    static let missingPicture: String = {
        let drawing = "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='90'><rect width='160' height='90' rx='10' fill='#8884'/><text x='80' y='49' font-family='-apple-system' font-size='12' text-anchor='middle' fill='#888'>Resim yok</text></svg>"
        return "data:image/svg+xml;base64," + Data(drawing.utf8).base64EncodedString()
    }()

    /// The page names its pictures by id; its sandbox can load nothing from the host, so they are written into it.
    static func html(_ html: String, with pictures: [String: String]) -> String {
        pictures.reduce(html) { $0.replacingOccurrences(of: "vega-media:\($1.key)", with: $1.value) }
    }

    static func picture(_ file: URL?) async -> String {
        guard let file else { return missingPicture }
        return await Task.detached(priority: .userInitiated) {
            guard let picture = MediaLibrary.shrink(file, longestSide: 1400) else { return missingPicture }
            let isOpaque = picture.cgImage.map { [.none, .noneSkipFirst, .noneSkipLast].contains($0.alphaInfo) } ?? false
            let data = isOpaque ? picture.jpegData(compressionQuality: 0.85) : picture.pngData()
            return data.map { "data:image/\(isOpaque ? "jpeg" : "png");base64,\($0.base64EncodedString())" } ?? missingPicture
        }.value
    }

    private static func load(_ name: String) -> String {
        Bundle.main.url(forResource: name, withExtension: "html").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? slot
    }
}

/// Heights already measured, kept between launches, so an old page does not push the conversation around when it is drawn again.
@MainActor private enum PageHeights {
    private static let key = "pageHeights"
    private static let limit = 300
    private static var known = UserDefaults.standard.dictionary(forKey: key) as? [String: Double] ?? [:]

    static subscript(id: String) -> CGFloat? { known[id].map { CGFloat($0) } }

    static func keep(_ height: CGFloat, for id: String) {
        guard known[id] != Double(height) else { return }
        if known.count >= limit { known = [:] }
        known[id] = Double(height)
        UserDefaults.standard.set(known, forKey: key)
    }
}

/// A page Vega drew, as wide as the conversation and as tall as its content. A taller one is cut and opens full screen.
struct PageRow: View {
    let id: String
    let title: String
    let html: String
    let images: [MediaItem]
    let conversation: Conversation
    /// The pictures of the page, by id; the page is drawn once they are here, so it does not jump.
    @State private var pictures: [String: String]?
    @State private var height: CGFloat
    @State private var waited = false
    @State private var failed = false
    @State private var expanded = false
    @State private var isNear = false
    @Environment(\.colorScheme) private var colorScheme
    private static let maxHeight: CGFloat = 440
    private static let minHeight: CGFloat = 48
    private static let fadeHeight: CGFloat = 72
    /// A page that still draws nothing this long after it came is called empty.
    private static let emptyAfter: Duration = .seconds(4)
    private static let emptyBelow: CGFloat = 8

    init(id: String, title: String, html: String, images: [MediaItem], conversation: Conversation) {
        self.id = id
        self.title = title
        self.html = html
        self.images = images
        self.conversation = conversation
        _pictures = State(initialValue: images.isEmpty ? [:] : nil)
        _height = State(initialValue: PageHeights[id] ?? 0)
    }

    var body: some View {
        Group {
            if failed {
                problem(String(localized: "Sayfa gösterilemedi."))
            } else if waited && height < Self.emptyBelow {
                problem(String(localized: "Bu sayfa boş çıktı."))
            } else {
                VStack(alignment: .trailing, spacing: 0) {
                    if isNear, pictures != nil {
                        page
                    } else {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .frame(height: height > 0 ? min(max(height, Self.minHeight), Self.maxHeight) : Self.minHeight * 3)
                            .accessibilityLabel("\(title) yükleniyor")
                    }
                    if !isCut && height >= Self.emptyBelow { smallExpandButton }
                }
            }
        }
        .nearScreen { isNear = $0 }
        .task(id: [isNear, conversation.isOnline]) { if isNear { await loadPictures() } }
        .task(id: isNear && pictures != nil) {
            guard isNear, pictures != nil else { return }
            try? await Task.sleep(for: Self.emptyAfter)
            if !Task.isCancelled { waited = true }
        }
        .fullScreenCover(isPresented: $expanded) {
            PageScreen(title: title, document: document, dark: colorScheme == .dark)
        }
    }

    private var document: String {
        PageTemplate.document(html: PageTemplate.html(html, with: pictures ?? [:]), dark: colorScheme == .dark)
    }
    private var isCut: Bool { height > Self.maxHeight }

    private func loadPictures() async {
        guard pictures == nil || pictures?.values.contains(PageTemplate.missingPicture) == true, conversation.isOnline || pictures == nil else { return }
        var loaded: [String: String] = [:]
        for image in images {
            await conversation.media.file(image).loadIfUseful()
            if Task.isCancelled { return }
            loaded[image.id] = await PageTemplate.picture(conversation.media.file(image).url)
        }
        pictures = loaded
    }

    private var page: some View {
        PageWebView(document: document, scrolls: false, onHeight: measured, onFail: { failed = true })
            .frame(maxWidth: .infinity)
            .frame(height: min(max(height, Self.minHeight), Self.maxHeight))
            .mask {
                VStack(spacing: 0) {
                    Color.black
                    if isCut {
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: Self.fadeHeight)
                    }
                }
            }
            .overlay { if isCut { expandButton } }
            .overlay { if height == 0 { ProgressView().accessibilityLabel("\(title) yükleniyor") } }
    }

    private var expandButton: some View {
        Button { expanded = true } label: {
            ZStack(alignment: .bottom) {
                Color.clear
                Label("Tam ekran", systemImage: "arrow.up.left.and.arrow.down.right")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Capsule().fill(Color(.secondarySystemBackground)))
                    .padding(.bottom, 4)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Tam ekran: \(title)"))
    }

    /// A page that fits has nothing to cut, yet it is enlarged and shared from the same full screen.
    private var smallExpandButton: some View {
        Button { expanded = true } label: {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(width: 44, height: 44, alignment: .trailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.bottom, -12)
        .accessibilityLabel(Text("Tam ekran: \(title)"))
    }

    private func problem(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func measured(_ value: CGFloat) {
        PageHeights.keep(value, for: id)
        height = value
    }
}

private struct PageScreen: View {
    let title: String
    let document: String
    let dark: Bool
    @State private var failed = false
    @State private var isDrawn = false
    @State private var isDrawing = false
    @State private var drawn: SharedFile?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if failed {
                    Text("Sayfa gösterilemedi.").foregroundStyle(.secondary)
                } else {
                    PageWebView(document: document, scrolls: true, onHeight: { _ in isDrawn = true }, onFail: { failed = true })
                        .ignoresSafeArea(edges: .bottom)
                        .overlay { if !isDrawn { ProgressView().accessibilityLabel("\(title) yükleniyor") } }
                }
            }
            .padding(.horizontal, 16)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Kapat") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    if isDrawing { ProgressView() } else { Button("Resim olarak paylaş", systemImage: "square.and.arrow.up", action: share).disabled(failed) }
                }
            }
        }
        .sheet(item: $drawn) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]).ignoresSafeArea() }
    }

    private func share() {
        isDrawing = true
        Task {
            drawn = await PagePicture.draw(document, title: title, dark: dark).map(SharedFile.init)
            isDrawing = false
        }
    }
}

/// An untrusted page in a web view of its own: no stored data, no files, and inside it the same
/// sandboxed frame the web chat uses. The page can report its height and open a tapped link, nothing else; what it
/// sends as a prompt or an answer is dropped, because the user's next sentence may answer a permission question.
struct PageWebView: UIViewRepresentable {
    let document: String
    let scrolls: Bool
    let onHeight: (CGFloat) -> Void
    let onFail: () -> Void

    fileprivate static let world = WKContentWorld.world(name: "vega-page-host")
    fileprivate static let handler = "vegaPage"
    fileprivate static let maxHeight: CGFloat = 20_000

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView { Self.webView(for: context.coordinator, scrolls: scrolls) }

    fileprivate static func webView(for coordinator: Coordinator, scrolls: Bool) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        configuration.allowsInlineMediaPlayback = true
        // From the start: the frame may report its height before this document ends.
        // Only this world sees the handler; the page's own scripts run in another one, in a frame below it.
        configuration.userContentController.add(coordinator, contentWorld: Self.world, name: Self.handler)
        configuration.userContentController.addUserScript(WKUserScript(
            source: Self.hostScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world
        ))
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = scrolls
        webView.scrollView.contentInsetAdjustmentBehavior = scrolls ? .automatic : .never
        // A tap on the status bar scrolls the conversation only while one scroll view answers to it.
        webView.scrollView.scrollsToTop = scrolls
        webView.allowsLinkPreview = false
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeight = onHeight
        context.coordinator.onFail = onFail
        context.coordinator.show(document, in: webView)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    private static let hostScript = """
    (function () {
      var post = function (message) { window.webkit.messageHandlers.\(handler).postMessage(message); };
      window.addEventListener('message', function (event) {
        var data = event.data, frame = document.querySelector('iframe');
        if (!frame || event.source !== frame.contentWindow || !data) return;
        if (data.type === 'openchamber:html-render:size' && data.height > 0) {
          frame.style.height = Math.min(data.height, \(Int(maxHeight))) + 'px';
          post({ height: data.height });
        }
        if (data.type === 'openchamber:html-render:open-link' && navigator.userActivation && navigator.userActivation.isActive) {
          post({ link: String(data.url) });
        }
      });
    })();
    """

    fileprivate static func shell(_ document: String) -> String {
        let source = document.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
        return """
        <!doctype html><html><head><meta charset="utf-8">\
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">\
        <style>:root{color-scheme:light dark}html,body{margin:0;background:transparent}iframe{display:block;width:100%;height:48px;border:0}</style></head>\
        <body><iframe sandbox="allow-scripts allow-forms" srcdoc="\(source)"></iframe></body></html>
        """
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var onHeight: (CGFloat) -> Void = { _ in }
        var onFail: () -> Void = {}
        private var shown: String?
        private var lastCrash: Date?
        private static let crashLoop: TimeInterval = 10
        private static let ownAddresses: Set<String> = ["about:blank", "about:srcdoc"]

        func show(_ document: String, in webView: WKWebView) {
            guard document != shown else { return }
            shown = document
            webView.loadHTMLString(PageWebView.shell(document), baseURL: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
            if let height = body["height"] as? Double, height.isFinite {
                onHeight(min(CGFloat(height), PageWebView.maxHeight))
            }
            if let link = body["link"] as? String, let url = URL(string: link), ["http", "https"].contains(url.scheme?.lowercased()) {
                UIApplication.shared.open(url)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            decisionHandler(Self.ownAddresses.contains(action.request.url?.absoluteString ?? "") ? .allow : .cancel)
        }

        /// iOS ends web processes in the background, which one reload repairs; a page that ends its own again is given up.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            let crashedAgain = lastCrash.map { Date().timeIntervalSince($0) < Self.crashLoop } ?? false
            lastCrash = Date()
            guard let document = shown, !crashedAgain else { return onFail() }
            shown = nil
            show(document, in: webView)
        }
    }
}

/// The whole page as one picture, drawn by a second web view behind the screen that is as tall as the page.
@MainActor private enum PagePicture {
    private static let width: CGFloat = 430
    private static let margin: CGFloat = 16
    private static let tallest: CGFloat = 6000
    private static let patience = Duration.seconds(6)
    /// Charts still draw after the page first knew its height.
    private static let settling = Duration.milliseconds(700)

    static func draw(_ document: String, title: String, dark: Bool) async -> URL? {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return nil }
        let coordinator = PageWebView.Coordinator()
        let webView = PageWebView.webView(for: coordinator, scrolls: false)
        webView.overrideUserInterfaceStyle = dark ? .dark : .light
        webView.frame = CGRect(x: 0, y: 0, width: width - margin * 2, height: 800)
        var height: CGFloat = 0
        coordinator.onHeight = { height = $0 }
        window.insertSubview(webView, at: 0)
        defer { webView.removeFromSuperview(); PageWebView.dismantleUIView(webView, coordinator: coordinator) }
        coordinator.show(document, in: webView)
        let deadline = ContinuousClock.now + patience
        while height == 0, ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(100)) }
        guard height > 0 else { return nil }
        try? await Task.sleep(for: settling)
        webView.frame.size.height = min(height, tallest)
        try? await Task.sleep(for: settling)
        guard let page = try? await webView.takeSnapshot(configuration: nil) else { return nil }
        let size = CGSize(width: width, height: page.size.height + margin * 2)
        let picture = UIGraphicsImageRenderer(size: size).pngData { context in
            (dark ? UIColor.black : .white).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            page.draw(at: CGPoint(x: margin, y: margin))
        }
        let name = title.components(separatedBy: CharacterSet(charactersIn: "/:\\")).joined(separator: "-").trimmingCharacters(in: .whitespaces)
        let file = URL.temporaryDirectory.appending(path: "\(name.isEmpty ? "Sayfa" : String(name.prefix(60))).png")
        return (try? picture.write(to: file)).map { file }
    }
}
