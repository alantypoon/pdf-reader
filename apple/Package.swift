// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "PDFReaderApple",
    platforms: [
        .macOS(.v14),
        .iOS(.v17)
    ],
    products: [
        .library(name: "PDFReaderCore", targets: ["PDFReaderCore"]),
        .library(name: "PDFReaderSharedUI", targets: ["PDFReaderSharedUI"]),
        .executable(name: "PDFReaderMac", targets: ["PDFReaderMac"])
    ],
    targets: [
        .target(
            name: "PDFReaderCore",
            path: "Sources/PDFReaderCore"
        ),
        .target(
            name: "PDFReaderSharedUI",
            dependencies: ["PDFReaderCore"],
            path: "Sources/PDFReaderSharedUI"
        ),
        .executableTarget(
            name: "PDFReaderMac",
            dependencies: ["PDFReaderCore", "PDFReaderSharedUI"],
            path: "Sources/PDFReaderMac"
        ),
        .testTarget(
            name: "PDFReaderCoreTests",
            dependencies: ["PDFReaderCore"],
            path: "Tests/PDFReaderCoreTests"
        )
    ]
)
