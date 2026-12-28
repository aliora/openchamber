import SwiftUI

extension SessionMachine {
    /// The picture of a machine, as OpenChamber draws it.
    enum Face: Equatable {
        case icon(String), letter(String), dot(UInt32)
    }

    private static let icons: Set = ["computer", "laptop", "server", "phone", "board", "cloud", "database", "terminal", "code", "ai"]
    private static let dots: [String: UInt32] = ["orange": 0xDA7756, "blue": 0x4F8EF7, "green": 0x4CAF7D, "violet": 0x9B7BEA, "rose": 0xE5627F, "gray": 0x8B8F98]

    /// What is missing or not known here gets OpenChamber's own picture.
    var face: Face {
        let parts = (logo ?? "").split(separator: ":", maxSplits: 1).map(String.init)
        if parts == ["letter"], let first = label.trimmingCharacters(in: .whitespaces).first { return .letter(String(first).uppercased(with: Locale(identifier: "tr"))) }
        if parts.count == 2, parts[0] == "icon", Self.icons.contains(parts[1]) { return .icon(parts[1]) }
        if parts.count == 2, parts[0] == "dot", let color = Self.dots[parts[1]] { return .dot(color) }
        return .icon(id == "local" ? "computer" : "server")
    }

    /// For a menu, which shows pictures but no views.
    @MainActor var menuImage: Image {
        if case .icon(let name) = face { return Image("machine-\(name)") }
        let renderer = ImageRenderer(content: MachineFace(machine: self, size: 22).foregroundStyle(.black))
        renderer.scale = 3
        guard let image = renderer.uiImage else { return Image("machine-server") }
        if case .dot = face { return Image(uiImage: image.withRenderingMode(.alwaysOriginal)) }
        return Image(uiImage: image.withRenderingMode(.alwaysTemplate))
    }
}

/// The picture of a machine in the colour of the text around it. Its name has to stand or be read beside it.
struct MachineFace: View {
    let machine: SessionMachine
    let size: CGFloat

    var body: some View {
        Group {
            switch machine.face {
            case .icon(let name): Image("machine-\(name)").resizable().scaledToFit()
            case .letter(let letter):
                Text(letter).font(.system(size: size * 0.62, weight: .semibold)).frame(width: size, height: size)
                    .background { RoundedRectangle(cornerRadius: size * 0.2).opacity(0.25) }
            case .dot(let color): Circle().fill(Color(rgb: color)).scaleEffect(0.62)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The same picture, growing with the text beside it.
struct MachineMark: View {
    let machine: SessionMachine
    @ScaledMetric private var size: CGFloat

    init(_ machine: SessionMachine, size: CGFloat, relativeTo style: Font.TextStyle = .body) {
        self.machine = machine
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
    }

    var body: some View { MachineFace(machine: machine, size: size) }
}

extension Color {
    init(rgb: UInt32) {
        self.init(.sRGB, red: Double(rgb >> 16 & 0xFF) / 255, green: Double(rgb >> 8 & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
    }

    init(light: UInt32, dark: UInt32) {
        self.init(UIColor { UIColor(Color(rgb: $0.userInterfaceStyle == .dark ? dark : light)) })
    }

    /// The system's secondary grey stays under 4.5:1 on white.
    static let quiet = Color(light: 0x6B6B70, dark: 0x98989F)
}
