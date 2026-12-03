import AppKit
import ApplicationServices
import Carbon
import Foundation

// `paste`: types the text on stdin into the app the owner is in, as the leading dictation apps do: the text goes on
// the clipboard, Cmd+V is sent, and what the clipboard held before comes back. The text is never an argument (any
// process may read those) and never printed. It is refused, with the text left on the clipboard for the owner to
// paste, when Anotaçaí is not allowed Accessibility (which macOS asks for posting keys) or when a password field has
// the focus (secure input). The clipboard copy is marked transient and concealed (nspasteboard.org), so clipboard
// managers leave it out of their history. What was there before comes back only if the clipboard still holds our
// text: something copied in between is never replaced.

struct PasteOutput: Encodable {
  let pasted: Bool
  let reason: String?
  let onClipboard: Bool?
  let restored: Bool?
}

/// The most text one paste takes: a long dictation is far shorter.
let pasteLimit = 20_000

enum PasteRefusal: String {
  case notTrusted = "not-trusted"
  case secureInput = "secure-input"
}

/// Why the text may not be typed, if it may not.
func pasteRefusal(trusted: Bool, secureInput: Bool) -> PasteRefusal? {
  if !trusted { return .notTrusted }
  return secureInput ? .secureInput : nil
}

/// The text of the bytes on stdin: UTF-8, not empty, at most pasteLimit characters, without NUL.
func pasteText(_ data: Data) -> String? {
  guard let text = String(data: data, encoding: .utf8), !text.isEmpty, text.count <= pasteLimit,
    !text.contains("\u{0}")
  else { return nil }
  return text
}

/// What the paste needs of a pasteboard, so that it can be checked without the real one.
protocol Board: AnyObject {
  var changeCount: Int { get }
  func snapshot() -> [[String: Data]]
  /// Puts the text alone on the board, marked transient and concealed; answers the new change count.
  func put(_ text: String) -> Int
  func restore(_ items: [[String: Data]])
}

let concealedTypeName = "org.nspasteboard.ConcealedType"

/// Puts back what the board held, but only while it still holds what we put there, and never a password: a
/// password manager clears its copy only while the clipboard is still its own, which a copy put back is not.
func restoreIfOurs(_ board: Board, _ saved: [[String: Data]], ours: Int) -> Bool {
  guard board.changeCount == ours, !saved.contains(where: { $0[concealedTypeName] != nil }) else { return false }
  board.restore(saved)
  return true
}

private let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
private let concealed = NSPasteboard.PasteboardType(concealedTypeName)

final class SystemBoard: Board {
  let board = NSPasteboard.general
  var changeCount: Int { board.changeCount }

  func snapshot() -> [[String: Data]] {
    (board.pasteboardItems ?? []).map { item in
      var kept: [String: Data] = [:]
      for type in item.types { if let data = item.data(forType: type) { kept[type.rawValue] = data } }
      return kept
    }
  }

  func put(_ text: String) -> Int {
    board.clearContents()
    let item = NSPasteboardItem()
    item.setString(text, forType: .string)
    item.setData(Data(), forType: transient)
    item.setData(Data(), forType: concealed)
    board.writeObjects([item])
    return board.changeCount
  }

  func restore(_ items: [[String: Data]]) {
    board.clearContents()
    let restored = items.map { kept in
      let item = NSPasteboardItem()
      for (type, data) in kept { item.setData(data, forType: NSPasteboard.PasteboardType(type)) }
      return item
    }
    if !restored.isEmpty { board.writeObjects(restored) }
  }
}

private let heldKeys: CGEventFlags = [.maskCommand, .maskShift, .maskAlternate, .maskControl, .maskSecondaryFn]

/// Waits up to a second for the owner to let go of the modifiers (the hotkey's own): held, they would make our
/// Cmd+V another chord.
private func waitForReleasedModifiers() {
  for _ in 0..<100 {
    if CGEventSource.flagsState(.combinedSessionState).intersection(heldKeys).isEmpty { return }
    usleep(10_000)
  }
}

/// Cmd+V from a source of its own, by the place of V on the keyboard, so that any layout gets a paste.
private func postPaste() {
  let source = CGEventSource(stateID: .privateState)
  let command = CGKeyCode(kVK_Command)
  let v = CGKeyCode(kVK_ANSI_V)
  let steps: [(CGKeyCode, Bool, CGEventFlags)] = [
    (command, true, .maskCommand), (v, true, .maskCommand), (v, false, .maskCommand), (command, false, []),
  ]
  for (key, down, flags) in steps {
    guard let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down) else { continue }
    event.flags = flags
    event.post(tap: .cghidEventTap)
  }
}

func paste() throws -> PasteOutput {
  // One byte more than the limit can hold in UTF-8, so that a longer text is refused rather than cut.
  let data = FileHandle.standardInput.readData(ofLength: pasteLimit * 4 + 1)
  guard data.count <= pasteLimit * 4, let text = pasteText(data) else { throw Failure.badArguments }
  let board = SystemBoard()
  if let refusal = pasteRefusal(trusted: AXIsProcessTrusted(), secureInput: IsSecureEventInputEnabled()) {
    _ = board.put(text)
    return PasteOutput(pasted: false, reason: refusal.rawValue, onClipboard: true, restored: nil)
  }
  let saved = board.snapshot()
  let ours = board.put(text)
  waitForReleasedModifiers()
  postPaste()
  // The app reads the clipboard when it takes the paste; 0.3 s is what it is given before ours goes.
  usleep(300_000)
  return PasteOutput(pasted: true, reason: nil, onClipboard: nil, restored: restoreIfOurs(board, saved, ours: ours))
}
