import { hotkeyParts } from './hotkeys.ts';

// A hotkey as the settings keep it (Electron's spelling, Control+Alt+D), as the macOS helper's `hotkey watch` takes it:
// a virtual key code, by the key's place on the keyboard (the settings record a press by its place too), and Carbon's
// modifier bits. The same for the key script of Windows, with Windows' own codes. And what the watch says, line by
// line, which is the same on both.

/** Carbon's modifier bits (HIToolbox Events.h). */
export const CARBON = { command: 256, shift: 512, option: 2048, control: 4096 } as const;

const MODIFIER_BITS: Record<string, number> = {
  Command: CARBON.command,
  CommandOrControl: CARBON.command,
  Super: CARBON.command,
  Control: CARBON.control,
  Alt: CARBON.option,
  AltGr: CARBON.option,
  Shift: CARBON.shift,
};

/** The ANSI virtual key codes of macOS (HIToolbox Events.h, kVK_*), by the names hotkeys.ts gives the keys. */
export const MAC_KEY_CODES: Record<string, number> = {
  A: 0x00,
  S: 0x01,
  D: 0x02,
  F: 0x03,
  H: 0x04,
  G: 0x05,
  Z: 0x06,
  X: 0x07,
  C: 0x08,
  V: 0x09,
  B: 0x0b,
  Q: 0x0c,
  W: 0x0d,
  E: 0x0e,
  R: 0x0f,
  Y: 0x10,
  T: 0x11,
  '1': 0x12,
  '2': 0x13,
  '3': 0x14,
  '4': 0x15,
  '6': 0x16,
  '5': 0x17,
  '=': 0x18,
  '9': 0x19,
  '7': 0x1a,
  '-': 0x1b,
  '8': 0x1c,
  '0': 0x1d,
  ']': 0x1e,
  O: 0x1f,
  U: 0x20,
  '[': 0x21,
  I: 0x22,
  P: 0x23,
  Return: 0x24,
  Enter: 0x24,
  L: 0x25,
  J: 0x26,
  "'": 0x27,
  K: 0x28,
  ';': 0x29,
  '\\': 0x2a,
  ',': 0x2b,
  '/': 0x2c,
  N: 0x2d,
  M: 0x2e,
  '.': 0x2f,
  Tab: 0x30,
  Space: 0x31,
  '`': 0x32,
  Backspace: 0x33,
  Escape: 0x35,
  Esc: 0x35,
  F17: 0x40,
  F18: 0x4f,
  F19: 0x50,
  F20: 0x5a,
  F5: 0x60,
  F6: 0x61,
  F7: 0x62,
  F3: 0x63,
  F8: 0x64,
  F9: 0x65,
  F11: 0x67,
  F13: 0x69,
  F16: 0x6a,
  F14: 0x6b,
  F10: 0x6d,
  F12: 0x6f,
  F15: 0x71,
  Insert: 0x72,
  Home: 0x73,
  PageUp: 0x74,
  Delete: 0x75,
  F4: 0x76,
  End: 0x77,
  F2: 0x78,
  PageDown: 0x79,
  F1: 0x7a,
  Left: 0x7b,
  Right: 0x7c,
  Down: 0x7d,
  Up: 0x7e,
};

export type MacHotkey = { keyCode: number; modifiers: number };

/** The modifier bits of Windows' RegisterHotKey (winuser.h, MOD_*). */
export const WIN_MOD = { alt: 1, control: 2, shift: 4, win: 8 } as const;

const WIN_MODIFIER_BITS: Record<string, number> = {
  Command: WIN_MOD.win,
  Super: WIN_MOD.win,
  CommandOrControl: WIN_MOD.control,
  Control: WIN_MOD.control,
  Alt: WIN_MOD.alt,
  AltGr: WIN_MOD.control | WIN_MOD.alt, // how Windows itself sees that key
  Shift: WIN_MOD.shift,
};

const WIN_NAMED: Record<string, number> = {
  Backspace: 0x08,
  Tab: 0x09,
  Return: 0x0d,
  Enter: 0x0d,
  Escape: 0x1b,
  Esc: 0x1b,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  Left: 0x25,
  Up: 0x26,
  Right: 0x27,
  Down: 0x28,
  Insert: 0x2d,
  Delete: 0x2e,
  ';': 0xba,
  '=': 0xbb,
  ',': 0xbc,
  '-': 0xbd,
  '.': 0xbe,
  '/': 0xbf,
  '`': 0xc0,
  '[': 0xdb,
  '\\': 0xdc,
  ']': 0xdd,
  "'": 0xde,
};

/** The virtual key of Windows (winuser.h, VK_*) for a key as hotkeys.ts names it. */
function winKeyCode(key: string): number | undefined {
  if (/^[A-Z0-9]$/.test(key)) return key.charCodeAt(0); // the letters and digits are their own codes
  const f = /^F([1-9]|1[0-9]|2[0-4])$/.exec(key);
  if (f) return 0x70 + Number(f[1]) - 1;
  return WIN_NAMED[key];
}

/**
 * The arguments of the Windows key script (resources/win/anotacai-keys.ps1) for a hotkey, or undefined when it
 * cannot be one there. The same shape as the macOS helper takes, with the codes of Windows.
 */
export function winHotkey(accelerator: string): MacHotkey | undefined {
  const parts = hotkeyParts(accelerator);
  if (!parts) return undefined;
  const keyCode = winKeyCode(parts.key);
  if (keyCode === undefined) return undefined;
  const modifiers = parts.modifiers.reduce((bits, m) => bits | (WIN_MODIFIER_BITS[m] ?? 0), 0);
  return { keyCode, modifiers };
}

/** The helper's arguments for a hotkey, or undefined when it cannot be one there (F21 to F24, Plus). */
export function macHotkey(accelerator: string): MacHotkey | undefined {
  const parts = hotkeyParts(accelerator);
  if (!parts) return undefined;
  const keyCode = MAC_KEY_CODES[parts.key];
  if (keyCode === undefined) return undefined;
  const modifiers = parts.modifiers.reduce((bits, m) => bits | (MODIFIER_BITS[m] ?? 0), 0);
  return { keyCode, modifiers };
}

/** A line of `hotkey watch`, or undefined when it is not one. */
export function parseHotkeyLine(line: string): { down: boolean } | { error: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { down, error } = value as Record<string, unknown>;
  if (typeof down === 'boolean') return { down };
  if (typeof error === 'string' && /^[a-z][a-z-]{0,39}$/.test(error)) return { error };
  return undefined;
}
