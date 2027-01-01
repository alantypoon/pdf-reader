// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "PDFReaderiPhone",
    platforms: [
        .iOS(.v17)
    ],
    products: [
        .library(name: "PDFReaderCore", targets: ["PDFReaderCore"]),
        .library(name: "PDFReaderSharedUI", targets: ["PDFReaderSharedUI"])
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
        .testTarget(
            name: "PDFReaderCoreTests",
            dependencies: ["PDFReaderCore"],
            path: "Tests/PDFReaderCoreTests"
        )
    ]
)
