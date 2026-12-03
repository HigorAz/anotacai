// swift-tools-version: 6.0
import PackageDescription

// Info.plist goes inside the binary: without a usage description macOS refuses calendar access.
let plist = Context.packageDirectory + "/Info.plist"

let package = Package(
  name: "anotacai-helper",
  platforms: [.macOS("14.2")],
  targets: [
    .executableTarget(
      name: "anotacai-helper",
      linkerSettings: [
        .unsafeFlags(
          ["-sectcreate", "__TEXT", "__info_plist", plist].flatMap { ["-Xlinker", $0] }),
        .linkedFramework("EventKit"),
        .linkedFramework("CoreAudio"),
        // Hot keys, the clipboard and the paste, and the front window (HotkeyWatch, Paste, FrontWindow).
        .linkedFramework("Carbon"),
        .linkedFramework("AppKit"),
        .linkedFramework("ApplicationServices"),
      ])
  ]
)
