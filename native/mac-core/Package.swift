// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "KoffPointerDaemon",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "KoffPointerCore", targets: ["KoffPointerCore"]),
        .executable(name: "KoffPointerDaemon", targets: ["KoffPointerDaemon"])
    ],
    targets: [
        .target(
            name: "KoffPointerCore",
            path: "Sources/KoffPointerCore",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("QuartzCore"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("Foundation"),
                .linkedFramework("Vision"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Carbon")
            ]
        ),
        .executableTarget(
            name: "KoffPointerDaemon",
            dependencies: ["KoffPointerCore"],
            path: "Sources/KoffPointerDaemon"
        ),
        .testTarget(
            name: "KoffPointerCoreTests",
            dependencies: ["KoffPointerCore"],
            path: "Tests/KoffPointerCoreTests"
        )
    ]
)
