import { describe, expect, test } from 'vitest';
import {
  acceleratorProblem,
  hotkeyClash,
  hotkeyLabel,
  hotkeyPlan,
  hotkeyProblems,
  type KeyPress,
  pressedKeys,
} from '../../../src/core/hotkeys.ts';
import { defaultSettings, SettingsSchema } from '../../../src/core/settings/schema.ts';

describe('pressedKeys: the keys of a press in a hotkey field', () => {
  const press = (code: string, over: Partial<KeyPress> = {}): KeyPress => ({
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...over,
  });

  test.each([
    [press('KeyR', { ctrlKey: true, altKey: true }), 'darwin', 'Control+Alt+R'],
    // Option changes the character on macOS (it types ® for R): the key is read where it is, not what it types.
    [press('KeyR', { altKey: true }), 'darwin', 'Alt+R'],
    [press('KeyK', { metaKey: true, shiftKey: true }), 'darwin', 'Shift+Command+K'],
    [press('KeyK', { metaKey: true, shiftKey: true }), 'win32', 'Shift+Super+K'],
    [press('Digit5', { ctrlKey: true }), 'win32', 'Control+5'],
    [press('F5'), 'darwin', 'F5'],
    [press('ArrowUp', { ctrlKey: true, altKey: true }), 'darwin', 'Control+Alt+Up'],
    [press('Minus', { ctrlKey: true }), 'darwin', 'Control+-'],
    [press('Space', { ctrlKey: true }), 'darwin', 'Control+Space'],
    [press('Backspace', { ctrlKey: true, altKey: true }), 'darwin', 'Control+Alt+Backspace'],
  ])('%o on %s is %s, a hotkey Electron takes', (p, platform, keys) => {
    expect(pressedKeys(p, platform)).toEqual({ keys });
    expect(acceleratorProblem(keys)).toBeUndefined();
  });

  test('modifiers alone wait for a key, and a key Anotaçaí cannot use says so', () => {
    for (const code of ['ControlLeft', 'AltRight', 'MetaLeft', 'ShiftLeft', 'OSLeft'])
      expect(pressedKeys(press(code, { ctrlKey: true }), 'darwin')).toBe('wait');
    expect(pressedKeys(press('NumpadAdd', { ctrlKey: true }), 'darwin')).toBe('unusable');
    expect(pressedKeys(press('', { ctrlKey: true }), 'darwin')).toBe('unusable');
  });
});

describe('acceleratorProblem', () => {
  test.each([
    'Control+Alt+J',
    'CommandOrControl+Shift+R',
    'Alt+F5',
    'Command+Option+P',
    'Ctrl+Alt+Space',
    'F9',
  ])('%s can be used', (text) => {
    expect(acceleratorProblem(text)).toBeUndefined();
  });

  test.each([
    ['', 'empty'],
    ['J', 'needs a modifier'],
    ['Shift+J', 'needs a modifier'],
    ['Control+Alt', 'needs a key'],
    ['Control+Alt+J+K', 'one key only'],
    ['Control+Control+J', 'a modifier twice'],
    ['Hyper+J', 'unknown: Hyper'],
    ['Control+Alt+é', 'unknown: é'],
    ['Control++J', 'unknown: '],
    [`Control+${'A'.repeat(70)}`, 'too long'],
  ])('%j cannot: %s', (text, problem) => {
    expect(acceleratorProblem(text)).toBe(problem);
  });
});

describe('the settings', () => {
  test('the defaults', () => {
    expect(defaultSettings()).toMatchObject({
      hotkeyJoin: 'Control+Alt+J',
      hotkeyRecord: 'Control+Alt+R',
      hotkeyPause: 'Control+Alt+P',
      teamsDesktop: false,
    });
  });

  test('an empty hotkey is off, a bad one is refused', () => {
    expect(SettingsSchema.safeParse({ hotkeyJoin: '' }).success).toBe(true);
    expect(SettingsSchema.safeParse({ hotkeyJoin: 'J' }).success).toBe(false);
    expect(SettingsSchema.safeParse({ teamsDesktop: 'yes' }).success).toBe(false);
  });
});

describe('hotkeyPlan', () => {
  const settings = defaultSettings();

  test('join next always; recording and pause only when recording can start', () => {
    expect(hotkeyPlan(settings, false)).toEqual([{ action: 'join-next', accelerator: 'Control+Alt+J' }]);
    expect(hotkeyPlan(settings, true)).toEqual([
      { action: 'join-next', accelerator: 'Control+Alt+J' },
      { action: 'record', accelerator: 'Control+Alt+R' },
      { action: 'pause', accelerator: 'Control+Alt+P' },
      { action: 'video', accelerator: 'Control+Alt+V' },
    ]);
  });

  test('one that is off is left out', () => {
    expect(hotkeyPlan({ ...settings, hotkeyJoin: '' }, false)).toEqual([]);
  });

  test('the same keys twice go to the first action only, in whatever spelling', () => {
    const same = {
      ...settings,
      hotkeyRecord: 'ctrl+alt+j',
      hotkeyPause: 'Alt+Control+J',
      hotkeyVideo: 'Control+Alt+J',
    };
    expect(hotkeyPlan(same, true)).toEqual([{ action: 'join-next', accelerator: 'Control+Alt+J' }]);
  });
});

describe('hotkeyLabel', () => {
  test('macOS shows the symbols, Windows the names', () => {
    expect(hotkeyLabel('Control+Alt+R', 'darwin')).toBe('⌃⌥R');
    expect(hotkeyLabel('CommandOrControl+Shift+R', 'darwin')).toBe('⇧⌘R');
    expect(hotkeyLabel('Control+Alt+R', 'win32')).toBe('Ctrl+Alt+R');
    expect(hotkeyLabel('CommandOrControl+Shift+R', 'win32')).toBe('Ctrl+Shift+R');
    expect(hotkeyLabel('', 'win32')).toBe('');
  });
});

describe('duplicates', () => {
  const settings = defaultSettings();

  test('keys another hotkey has, in whatever spelling, name that one; off or its own do not', () => {
    expect(hotkeyClash(settings, 'hotkeyPause', 'alt+ctrl+j')).toBe('hotkeyJoin');
    expect(hotkeyClash(settings, 'hotkeyJoin', 'Control+Alt+J')).toBeUndefined();
    expect(hotkeyClash(settings, 'hotkeyJoin', 'Control+Alt+K')).toBeUndefined();
    expect(hotkeyClash({ ...settings, hotkeyRecord: '' }, 'hotkeyJoin', '')).toBeUndefined();
  });

  test('saved twice: the later one says which it is the same as', () => {
    expect(hotkeyProblems(settings)).toEqual([]);
    expect(hotkeyProblems({ ...settings, hotkeyPause: 'Ctrl+Alt+J' })).toEqual([
      { setting: 'hotkeyPause', same: 'hotkeyJoin' },
    ]);
  });
});

describe('the dictation key', () => {
  test('only where dictation is, and when recording can capture the microphone', () => {
    const settings = defaultSettings();
    expect(settings.hotkeyDictate).toBe('Control+Alt+D');
    expect(hotkeyPlan(settings, true).map((p) => p.action)).not.toContain('dictate');
    expect(hotkeyPlan(settings, true, true).at(-1)).toEqual({
      action: 'dictate',
      accelerator: 'Control+Alt+D',
    });
    expect(hotkeyPlan(settings, false, true).map((p) => p.action)).toEqual(['join-next']);
  });
});
