import SwiftUI

/// What was said during one nap, with the time of each sentence. A long nap shows its end here and the rest in a list.
struct NapNotesRow: View {
    let notes: [Line]
    let onDelete: () -> Void
    @State private var showsAll = false

    private static let shown = 6

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Uyurken söylediklerin", systemImage: "moon.zzz").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                Button("Uyku notlarını sil", systemImage: "trash", action: onDelete)
                    .labelStyle(.iconOnly)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .frame(height: 24)
            if notes.count > Self.shown {
                Button("Tümünü göster (\(notes.count))") { showsAll = true }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.plain)
                    .foregroundStyle(.tint)
                    .frame(minHeight: 44)
            }
            ForEach(notes.suffix(Self.shown)) { NapNote(line: $0) }
        }
        .padding(14)
        .background(Color.accentColor.opacity(0.1), in: .rect(cornerRadius: 19))
        .padding(.leading, 44)
        .sheet(isPresented: $showsAll) {
            NavigationStack {
                List(notes) { NapNote(line: $0) }
                    .listStyle(.plain)
                    .navigationTitle("Uyurken söylediklerin")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("Bitti") { showsAll = false } }
            }
        }
    }
}

private struct NapNote: View {
    let line: Line

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let at = line.at {
                Text(Date(timeIntervalSince1970: at / 1000), format: .dateTime.hour().minute())
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Text(line.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
