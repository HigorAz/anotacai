import AppKit
import ApplicationServices
import Foundation

// `accessibility status`: whether Anotaçaí may post keys and read other apps' windows (Accessibility), with no
// question. `accessibility request`: the same, after macOS is asked to show its own question; the answer comes
// later, in System Settings, so the state is read again afterwards.
//
// `front-window`: the app in front, by its name and bundle id (no permission), and when Accessibility is allowed the
// title of its focused window and, in a browser, the address of the page. The title is cleaned of the browser's
// name and an unread count. Only http and https addresses are given. Nothing is printed but this one line.

struct TrustedOutput: Encodable {
  let trusted: Bool
}

func accessibilityStatus() -> TrustedOutput {
  TrustedOutput(trusted: AXIsProcessTrusted())
}

func accessibilityRequest() -> TrustedOutput {
  // The key's own value; the constant is a global that Swift 6 will not read from here.
  let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
  return TrustedOutput(trusted: AXIsProcessTrustedWithOptions(options))
}

struct FrontWindowOutput: Encodable {
  let app: String?
  let bundleId: String?
  let title: String?
  let url: String?
  let trusted: Bool
}

let windowTitleLimit = 200
let addressLimit = 2048

private let browserSuffixes = [
  " - Google Chrome", " - Microsoft Edge", " - Microsoft\u{200B} Edge", " — Mozilla Firefox", " - Mozilla Firefox",
  " - Brave", " - Opera", " - Vivaldi", " - Arc",
]

/// The title as a meeting file would name it: on one line, without what the browser adds after it (its name, and a
/// profile after that) or an unread count before it, at most windowTitleLimit characters. Nil when nothing is left.
func cleanTitle(_ raw: String) -> String? {
  // The browser's part is cut before any trimming: a title of nothing but it begins with its own space.
  var title = raw.components(separatedBy: .newlines).joined(separator: " ")
  for suffix in browserSuffixes {
    if let found = title.range(of: suffix, options: .backwards) { title = String(title[..<found.lowerBound]) }
  }
  title = title.trimmingCharacters(in: .whitespaces)
  if let count = title.range(of: #"^\(\d{1,3}\+?\)\s*"#, options: .regularExpression) {
    title.removeSubrange(count)
  }
  title = title.trimmingCharacters(in: .whitespaces)
  if title.count > windowTitleLimit {
    title = String(title.prefix(windowTitleLimit)).trimmingCharacters(in: .whitespaces)
  }
  return title.isEmpty ? nil : title
}

/// An address worth keeping: http or https with a host, at most addressLimit characters.
func webAddress(_ raw: String?) -> String? {
  guard let raw, raw.count <= addressLimit, let url = URL(string: raw),
    let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
    let host = url.host, !host.isEmpty
  else { return nil }
  return raw
}

private let browsers: Set<String> = [
  "com.google.Chrome", "com.google.Chrome.beta", "com.microsoft.edgemac", "com.apple.Safari",
  "com.apple.SafariTechnologyPreview", "com.brave.Browser", "company.thebrowser.Browser", "org.mozilla.firefox",
  "com.operasoftware.Opera", "com.vivaldi.Vivaldi",
]

private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

private func text(_ value: CFTypeRef?) -> String? {
  if let s = value as? String { return s }
  if let u = value as? URL { return u.absoluteString }
  return nil
}

/// The address of the first web page under the window, looked for a little way down only.
private func pageAddress(in window: AXUIElement) -> String? {
  if let document = webAddress(text(attribute(window, "AXDocument"))) { return document }
  var queue: [(AXUIElement, Int)] = [(window, 0)]
  var seen = 0
  while !queue.isEmpty, seen < 400 {
    let (element, depth) = queue.removeFirst()
    seen += 1
    if (attribute(element, kAXRoleAttribute) as? String) == "AXWebArea",
      let address = webAddress(text(attribute(element, "AXURL")))
    {
      return address
    }
    guard depth < 12, let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] else { continue }
    queue.append(contentsOf: children.map { ($0, depth + 1) })
  }
  return nil
}

@MainActor
func frontWindow() -> FrontWindowOutput {
  let front = NSWorkspace.shared.frontmostApplication
  let trusted = AXIsProcessTrusted()
  guard let front, trusted else {
    return FrontWindowOutput(
      app: front?.localizedName, bundleId: front?.bundleIdentifier, title: nil, url: nil, trusted: trusted)
  }
  let app = AXUIElementCreateApplication(front.processIdentifier)
  AXUIElementSetMessagingTimeout(app, 0.5)
  var title: String?
  var address: String?
  if let value = attribute(app, kAXFocusedWindowAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() {
    let window = value as! AXUIElement  // checked by its type id just above
    title = (attribute(window, kAXTitleAttribute) as? String).flatMap(cleanTitle)
    if let id = front.bundleIdentifier, browsers.contains(id) { address = pageAddress(in: window) }
  }
  return FrontWindowOutput(
    app: front.localizedName, bundleId: front.bundleIdentifier, title: title, url: address, trusted: true)
}
