import AppKit
import Carbon
import Foundation

// `hotkey watch <keyCode> <modifiers>`: one global hot key, held for as long as the helper runs, and a JSON line each
// time it goes down or up, `{"down":true}` or `{"down":false}`. Carbon's hot keys report both and need no
// permission: they see their own keys only, never other typing (sindresorhus/KeyboardShortcuts says the same of
// them). The key is a macOS virtual key code, by its place on the keyboard, and the modifiers are Carbon's (command
// 256, shift 512, option 2048, control 4096). When another app holds the same keys the line is
// `{"error":"register"}` and the helper ends. Ends when stdin closes, which is how the app says it is gone.

struct DownOutput: Encodable {
  let down: Bool
}

struct HotkeyKeys: Equatable {
  let keyCode: UInt32
  let modifiers: UInt32
}

/// command, shift, option and control, as Carbon has them.
let carbonModifiers = UInt32(cmdKey | shiftKey | optionKey | controlKey)
private let typingModifiers = UInt32(cmdKey | optionKey | controlKey)

/// F1 to F20: a hot key may be one of them alone.
let functionKeyCodes: Set<UInt32> = [
  0x7A, 0x78, 0x63, 0x76, 0x60, 0x61, 0x62, 0x64, 0x65, 0x6D, 0x67, 0x6F, 0x69, 0x6B, 0x71, 0x6A, 0x40, 0x4F, 0x50,
  0x5A,
]

/// The arguments of `hotkey watch`. Every other key needs command, option or control, as the app's hotkeys do: with
/// shift alone or nothing, it would take ordinary typing.
func hotkeyKeys(_ arguments: ArraySlice<String>) throws -> HotkeyKeys {
  guard arguments.count == 2, let codeText = arguments.first, let modifierText = arguments.last,
    codeText.allSatisfy(\.isASCII), modifierText.allSatisfy(\.isASCII),
    codeText.allSatisfy(\.isNumber), modifierText.allSatisfy(\.isNumber),
    let keyCode = UInt32(codeText), let modifiers = UInt32(modifierText),
    keyCode <= 0x7F, modifiers & ~carbonModifiers == 0,
    modifiers & typingModifiers != 0 || functionKeyCodes.contains(keyCode)
  else { throw Failure.badArguments }
  return HotkeyKeys(keyCode: keyCode, modifiers: modifiers)
}

/// Whether a change of the key is news: a key held down says so once.
func hotkeyChange(_ last: Bool?, _ now: Bool) -> Bool? {
  last == now ? nil : now
}

private nonisolated(unsafe) var lastDown: Bool?

private func heard(_ down: Bool) {
  guard let news = hotkeyChange(lastDown, down) else { return }
  lastDown = news
  emit(DownOutput(down: news))
}

private let signature: OSType = 0x5253_4E48  // "RSNH"

@MainActor
func hotkeyWatch(_ keys: HotkeyKeys) -> Never {
  let app = NSApplication.shared
  // No Dock icon and no menu: the helper is never an app the owner sees.
  app.setActivationPolicy(.prohibited)
  var types = [
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
    EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
  ]
  let handler: EventHandlerUPP = { _, event, _ in
    guard let event else { return OSStatus(eventNotHandledErr) }
    heard(GetEventKind(event) == UInt32(kEventHotKeyPressed))
    return noErr
  }
  guard InstallEventHandler(GetApplicationEventTarget(), handler, 2, &types, nil, nil) == noErr else {
    emit(ErrorOutput(error: "handler"))
    exit(1)
  }
  var ref: EventHotKeyRef?
  let id = EventHotKeyID(signature: signature, id: 1)
  guard
    RegisterEventHotKey(keys.keyCode, keys.modifiers, id, GetApplicationEventTarget(), 0, &ref) == noErr,
    ref != nil
  else {
    emit(ErrorOutput(error: "register"))
    exit(1)
  }
  // The app closes stdin when it stops the watch or when it is gone.
  DispatchQueue.global().async {
    while FileHandle.standardInput.availableData.count > 0 {}
    exit(0)
  }
  app.run()
  exit(0)
}
