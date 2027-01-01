import SwiftUI
import PDFReaderCore

public struct AppPalette {
    public let bgTop: Color
    public let bgBottom: Color
    public let sidebarBg: Color
    public let surface: Color
    public let text: Color
    public let textSecondary: Color
    public let border: Color
    public let accent: Color
    public let accentText: Color
    public let iconBtnBg: Color
    public let iconBtnBorder: Color
    public let iconBtnText: Color

    public func themeActionBtnBg(_ mode: AppThemeMode) -> Color {
        mode == .dark ? Color(hex: "#16213e") : Color.white
    }

    public static func forTheme(_ mode: AppThemeMode) -> AppPalette {
        switch mode {
        case .light:
            return AppPalette(
                bgTop: Color(hex: "#eef4f8"),
                bgBottom: Color(hex: "#f7fafc"),
                sidebarBg: Color.white.opacity(0.92),
                surface: Color(hex: "#f8fafc"),
                text: Color(hex: "#102033"),
                textSecondary: Color(hex: "#52657a"),
                border: Color(hex: "#d7e0e8"),
                accent: Color(hex: "#1f4d6c"),
                accentText: .white,
                iconBtnBg: Color(hex: "#f4f9fc"),
                iconBtnBorder: Color(hex: "#c9d7e3"),
                iconBtnText: Color(hex: "#1f4d6c")
            )
        case .dark:
            return AppPalette(
                bgTop: Color(hex: "#1a1a2e"),
                bgBottom: Color(hex: "#16213e"),
                sidebarBg: Color(hex: "#1a1a2e").opacity(0.95),
                surface: Color(hex: "#16213e"),
                text: Color(hex: "#e0e0e0"),
                textSecondary: Color(hex: "#a0a0b0"),
                border: Color(hex: "#2a2a3e"),
                accent: Color(hex: "#89b4fa"),
                accentText: Color(hex: "#102033"),
                iconBtnBg: Color(hex: "#16213e"),
                iconBtnBorder: Color(hex: "#2a2a3e"),
                iconBtnText: Color(hex: "#89b4fa")
            )
        }
    }
}

public extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        var rgb: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&rgb)
        let r = Double((rgb >> 16) & 0xFF) / 255.0
        let g = Double((rgb >> 8) & 0xFF) / 255.0
        let b = Double(rgb & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b)
    }

    var hexString: String {
        #if canImport(AppKit)
        let ns = NSColor(self).usingColorSpace(.sRGB) ?? NSColor.black
        return String(format: "#%02x%02x%02x", Int(ns.redComponent * 255), Int(ns.greenComponent * 255), Int(ns.blueComponent * 255))
        #elseif canImport(UIKit)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(self).getRed(&r, green: &g, blue: &b, alpha: &a)
        return String(format: "#%02x%02x%02x", Int(r * 255), Int(g * 255), Int(b * 255))
        #else
        return "#9acd32"
        #endif
    }
}
