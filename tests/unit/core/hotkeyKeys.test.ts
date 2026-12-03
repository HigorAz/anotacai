import { describe, expect, test } from 'vitest';
import {
  CARBON,
  MAC_KEY_CODES,
  macHotkey,
  parseHotkeyLine,
  WIN_MOD,
  winHotkey,
} from '../../../src/core/hotkeyKeys.ts';

describe('a hotkey as the macOS helper takes it', () => {
  test('the dictation and video defaults, by the place of their keys and Carbon bits', () => {
    expect(macHotkey('Control+Alt+D')).toEqual({ keyCode: 0x02, modifiers: CARBON.control | CARBON.option });
    expect(macHotkey('Control+Alt+V')).toEqual({ keyCode: 0x09, modifiers: CARBON.control | CARBON.option });
    expect(macHotkey('Shift+Command+R')).toEqual({ keyCode: 0x0f, modifiers: CARBON.shift | CARBON.command });
    expect(macHotkey('CommandOrControl+Space')).toEqual({ keyCode: 0x31, modifiers: CARBON.command });
    expect(macHotkey('F13')).toEqual({ keyCode: 0x69, modifiers: 0 });
  });

  test('every letter and digit has its own code, and the codes are those of the keyboard', () => {
    const named = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].map((k) => MAC_KEY_CODES[k]);
    expect(named.every((c) => c !== undefined)).toBe(true);
    expect(new Set(named).size).toBe(named.length);
    // A few that are easy to get wrong (Events.h).
    expect([MAC_KEY_CODES['5'], MAC_KEY_CODES['6'], MAC_KEY_CODES.F1, MAC_KEY_CODES.F19]).toEqual([
      0x17, 0x16, 0x7a, 0x50,
    ]);
  });

  test('one that cannot be a hotkey, or has no key there, is undefined', () => {
    for (const text of ['', 'D', 'Shift+D', 'Control+Alt', 'Control+F24', 'Control+Plus', 'Control+Alt+Ç'])
      expect(macHotkey(text), text).toBeUndefined();
  });
});

describe('a hotkey as the key script of Windows takes it', () => {
  test('the dictation default and others, by the virtual keys and modifier bits of Windows', () => {
    expect(winHotkey('Control+Alt+D')).toEqual({ keyCode: 0x44, modifiers: WIN_MOD.control | WIN_MOD.alt });
    expect(winHotkey('Shift+Super+R')).toEqual({ keyCode: 0x52, modifiers: WIN_MOD.shift | WIN_MOD.win });
    expect(winHotkey('CommandOrControl+Space')).toEqual({ keyCode: 0x20, modifiers: WIN_MOD.control });
    expect(winHotkey('Control+7')).toEqual({ keyCode: 0x37, modifiers: WIN_MOD.control });
    expect(winHotkey('F13')).toEqual({ keyCode: 0x7c, modifiers: 0 });
    expect(winHotkey('Control+F24')).toEqual({ keyCode: 0x87, modifiers: WIN_MOD.control });
    expect(winHotkey('Alt+;')).toEqual({ keyCode: 0xba, modifiers: WIN_MOD.alt });
  });

  test('every code and every set of modifiers is one the script takes', () => {
    for (const key of [
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      'F1',
      'F12',
      'Space',
      'Tab',
      'Delete',
      '/',
    ]) {
      const keys = winHotkey(`Control+Alt+Shift+Super+${key}`);
      expect(keys?.keyCode, key).toBeGreaterThanOrEqual(1);
      expect(keys?.keyCode, key).toBeLessThanOrEqual(254);
      expect(keys?.modifiers, key).toBe(15);
    }
  });

  test('one that cannot be a hotkey, or has no key there, is undefined', () => {
    for (const text of ['', 'D', 'Shift+D', 'Control+Alt', 'Control+Plus', 'Control+Alt+Ç'])
      expect(winHotkey(text), text).toBeUndefined();
  });
});

describe('a line of the watch', () => {
  test('down and up, and an error by its code', () => {
    expect(parseHotkeyLine('{"down":true}')).toEqual({ down: true });
    expect(parseHotkeyLine('{"down":false}')).toEqual({ down: false });
    expect(parseHotkeyLine('{"error":"register"}')).toEqual({ error: 'register' });
  });

  test('anything else is nothing', () => {
    for (const line of [
      '',
      'noise',
      '{}',
      '[]',
      'null',
      '{"down":1}',
      '{"error":"Has Spaces"}',
      '{"error":""}',
    ])
      expect(parseHotkeyLine(line), line).toBeUndefined();
  });
});
