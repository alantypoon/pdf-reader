import Foundation

/// Converts basic LaTeX math expressions to readable Unicode math text for native SwiftUI rendering,
/// mirroring the Unicode fallback behavior of `src/components/MathText.jsx`.
public enum MathFormatter {
    private static let replacements: [(String, String)] = [
        ("\\alpha", "α"), ("\\beta", "β"), ("\\gamma", "γ"), ("\\delta", "δ"),
        ("\\theta", "θ"), ("\\lambda", "λ"), ("\\mu", "μ"), ("\\pi", "π"),
        ("\\sigma", "σ"), ("\\omega", "ω"), ("\\Delta", "Δ"), ("\\Sigma", "Σ"),
        ("\\Omega", "Ω"), ("\\times", "×"), ("\\div", "÷"), ("\\pm", "±"),
        ("\\leq", "≤"), ("\\geq", "≥"), ("\\neq", "≠"), ("\\approx", "≈"),
        ("\\rightarrow", "→"), ("\\to", "→"), ("\\leftarrow", "←"), ("\\leftrightarrow", "↔"),
        ("\\infty", "∞"), ("\\degree", "°"), ("^\\circ", "°"), ("\\cdot", "·"),
        ("\\sqrt", "√"), ("\\le", "≤"), ("\\ge", "≥")
    ]

    private static let superscripts: [Character: Character] = [
        "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
        "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
        "+": "⁺", "-": "⁻", "n": "ⁿ", "i": "ⁱ"
    ]

    private static let subscripts: [Character: Character] = [
        "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
        "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
        "+": "₊", "-": "₋"
    ]

    public static func format(_ input: String) -> String {
        var out = input
        for (latex, uni) in replacements {
            out = out.replacingOccurrences(of: latex, with: uni)
        }
        // Strip $ delimiters
        out = out.replacingOccurrences(of: "$$", with: "")
        out = out.replacingOccurrences(of: "$", with: "")
        // Simple ^{x} and _{x} conversion
        out = replaceScripts(in: out, marker: "^", map: superscripts)
        out = replaceScripts(in: out, marker: "_", map: subscripts)
        // Simple \frac{a}{b} -> a/b
        while let range = out.range(of: #"\\frac\{([^}]*)\}\{([^}]*)\}"#, options: .regularExpression) {
            let sub = String(out[range])
            let stripped = sub.replacingOccurrences(of: "\\frac{", with: "").dropLast()
            let parts = stripped.components(separatedBy: "}{")
            let rep = parts.count == 2 ? "(\(parts[0]))/(\(parts[1]))" : sub
            out.replaceSubrange(range, with: rep)
        }
        return out
    }

    private static func replaceScripts(in text: String, marker: Character, map: [Character: Character]) -> String {
        var result = ""
        let chars = Array(text)
        var i = 0
        while i < chars.count {
            if chars[i] == marker, i + 1 < chars.count {
                if chars[i + 1] == "{", let closeIdx = chars[(i + 2)...].firstIndex(of: "}") {
                    let inner = chars[(i + 2)..<closeIdx]
                    if inner.allSatisfy({ map[$0] != nil }) {
                        result.append(contentsOf: inner.compactMap { map[$0] })
                        i = closeIdx + 1
                        continue
                    }
                } else if let mapped = map[chars[i + 1]] {
                    result.append(mapped)
                    i += 2
                    continue
                }
            }
            result.append(chars[i])
            i += 1
        }
        return result
    }
}
