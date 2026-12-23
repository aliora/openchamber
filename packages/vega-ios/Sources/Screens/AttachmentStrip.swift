import SwiftUI

/// The files that go with the next message.
struct AttachmentStrip: View {
    let outbox: Outbox

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(outbox.attachments) { attachment in
                    AttachmentTile(attachment: attachment) { outbox.remove(attachment) }.transition(.blurReplace)
                }
            }
            .padding(.horizontal, 4)
            .padding(.bottom, 8)
        }
        .scrollIndicators(.hidden)
        .defaultScrollAnchor(.trailing, for: .sizeChanges)
        .animation(.easeInOut(duration: 0.2), value: outbox.attachments.map(\.id))
    }
}

private struct AttachmentTile: View {
    let attachment: Attachment
    let remove: () -> Void

    private static let side: CGFloat = 72

    var body: some View {
        ZStack {
            if let thumbnail = attachment.thumbnail {
                Image(uiImage: thumbnail).resizable().scaledToFill()
            } else {
                VStack(spacing: 4) {
                    Image(systemName: symbol).font(.title3)
                    Text(attachment.name).font(.caption2).lineLimit(1).truncationMode(.middle)
                }
                .foregroundStyle(.secondary)
                .padding(6)
            }
            if attachment.problem != nil {
                Color.black.opacity(0.5)
                Button("Yeniden dene", systemImage: canRetry ? "arrow.clockwise" : "exclamationmark.triangle.fill", action: attachment.start)
                    .labelStyle(.iconOnly).foregroundStyle(.white).disabled(!canRetry)
            } else if attachment.progress != nil {
                Color.black.opacity(0.35)
                MediaProgress(progress: attachment.progress).tint(.white).foregroundStyle(.white)
            }
        }
        .frame(width: Self.side, height: Self.side)
        .background(Color.primary.opacity(0.06))
        .clipShape(.rect(cornerRadius: 16))
        .overlay(alignment: .topTrailing) {
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill")
                    .symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6))
                    .padding(4)
                    .frame(width: 36, height: 36, alignment: .topTrailing)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Kaldır: \(attachment.name)")
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(attachment.name), \(state)")
    }

    private var canRetry: Bool { attachment.problem?.canRetry == true }
    private var state: String { attachment.problem?.text ?? (attachment.item == nil ? "gönderiliyor" : "hazır") }
    private var symbol: String { MediaItem(id: "", kind: attachment.kind, name: attachment.name, mime: "").symbol }
}
