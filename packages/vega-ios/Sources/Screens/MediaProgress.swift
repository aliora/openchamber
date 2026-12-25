import SwiftUI

struct MediaProgress: View {
    let progress: Double?

    var body: some View {
        if let progress, progress > 0 {
            ProgressView(value: min(progress, 1)).progressViewStyle(.circular).controlSize(.regular)
        } else {
            ProgressView()
        }
    }
}
