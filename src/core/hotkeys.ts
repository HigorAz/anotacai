/** What a global hotkey does. */
export type HotkeyAction = 'join-next' | 'record' | 'pause' | 'video' | 'dictate';

/** The setting that holds each one. An empty one is off. */
export const HOTKEY_SETTINGS = {
  'join-next': 'hotkeyJoin',
  record: 'hotkeyRecord',
  pause: 'hotkeyPause',
  video: 'hotkeyVideo',
  dictate: 'hotkeyDictate',
} as const satisfies Record<HotkeyAction, string>;

export type HotkeySetting = (typeof HOTKEY_SETTINGS)[HotkeyAction];
type HotkeySettings = Record<HotkeySetting, string>;

const MODIFIERS: Record<string, string> = {
  command: 'Command',
  cmd: 'Command',
  control: 'Control',
  ctrl: 'Control',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'AltGr',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
};

const NAMED = [
  'Space',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Return',
  'Enter',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Escape',
  'Esc',
  'Plus',
];
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/i;
const MAX = 60;

function keyName(part: string): string | undefined {
  if (/^[A-Za-z0-9]$/.test(part) || /^[,.;'/[\]\\=`-]$/.test(part)) return part.toUpperCase();
  if (FUNCTION_KEY.test(part)) return part.toUpperCase();
  return NAMED.find((n) => n.toLowerCase() === part.toLowerCase());
}

export type Parsed = { modifiers: string[]; key: string };

function parse(text: string): Parsed | string {
  if (text === '') return 'empty';
  if (text.length > MAX) return 'too long';
  const modifiers: string[] = [];
  let key: string | undefined;
  for (const part of text.split('+')) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (modifier !== undefined) {
      if (modifiers.includes(modifier)) return 'a modifier twice';
      modifiers.push(modifier);
      continue;
    }
    const name = keyName(part);
    if (name === undefined) return `unknown: ${part}`;
    if (key !== undefined) return 'one key only';
    key = name;
  }
  if (key === undefined) return 'needs a key';
  if (!FUNCTION_KEY.test(key) && modifiers.every((m) => m === 'Shift')) return 'needs a modifier';
  return { modifiers, key };
}

/** The modifiers and the key of a hotkey as Electron spells it, each in its one spelling; undefined when unusable. */
export function hotkeyParts(text: string): Parsed | undefined {
  const parsed = parse(text);
  return typeof parsed === 'string' ? undefined : parsed;
}

/** Why a hotkey as Electron spells it cannot be used, or undefined when it can. */
export function acceleratorProblem(text: string): string | undefined {
  const parsed = parse(text);
  return typeof parsed === 'string' ? parsed : undefined;
}

const canonical = ({ modifiers, key }: Parsed) => [...modifiers.toSorted(), key].join('+');

/**
 * The hotkeys to register, in the order of the actions. Recording and pausing only when recording can start at
 * all; dictation only where it is (macOS) and the microphone can be captured. Keys that are off, cannot be used or
 * are taken by an action before are left out.
 */
export function hotkeyPlan(
  settings: HotkeySettings,
  recordingAvailable: boolean,
  dictation = false,
): { action: HotkeyAction; accelerator: string }[] {
  const taken = new Set<string>();
  const plan: { action: HotkeyAction; accelerator: string }[] = [];
  for (const action of Object.keys(HOTKEY_SETTINGS) as HotkeyAction[]) {
    if (action !== 'join-next' && !recordingAvailable) continue;
    if (action === 'dictate' && !dictation) continue;
    const accelerator = settings[HOTKEY_SETTINGS[action]];
    const parsed = parse(accelerator);
    if (typeof parsed === 'string' || taken.has(canonical(parsed))) continue;
    taken.add(canonical(parsed));
    plan.push({ action, accelerator });
  }
  return plan;
}

const MAC_ORDER = ['Control', 'Alt', 'AltGr', 'Shift', 'Command', 'CommandOrControl', 'Super'];
const PC_ORDER = ['Control', 'CommandOrControl', 'Alt', 'AltGr', 'Shift', 'Command', 'Super'];
const MAC_SYMBOLS: Record<string, string> = {
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  Command: '⌘',
  CommandOrControl: '⌘',
  Super: '⌘',
  AltGr: '⌥',
};
const PC_NAMES: Record<string, string> = {
  Control: 'Ctrl',
  CommandOrControl: 'Ctrl',
  Command: 'Win',
  Super: 'Win',
  Alt: 'Alt',
  AltGr: 'AltGr',
  Shift: 'Shift',
};

/** How a hotkey is shown: `⌃⌥R` on macOS, `Ctrl+Alt+R` elsewhere. Empty when it cannot be used. */
export function hotkeyLabel(accelerator: string, platform: string): string {
  const parsed = parse(accelerator);
  if (typeof parsed === 'string') return '';
  const mac = platform === 'darwin';
  const rank = mac ? MAC_ORDER : PC_ORDER;
  const order = parsed.modifiers.toSorted((a, b) => rank.indexOf(a) - rank.indexOf(b));
  if (mac) return [...order.map((m) => MAC_SYMBOLS[m]), parsed.key].join('');
  return [...order.map((m) => PC_NAMES[m]), parsed.key].join('+');
}

const keysOf = (text: string): string | undefined => {
  const parsed = parse(text);
  return typeof parsed === 'string' ? undefined : canonical(parsed);
};

/** The other hotkey that has these keys already, if any. One that is off clashes with nothing. */
export function hotkeyClash(
  settings: HotkeySettings,
  setting: HotkeySetting,
  text: string,
): HotkeySetting | undefined {
  const keys = keysOf(text);
  if (keys === undefined) return undefined;
  const others = Object.values(HOTKEY_SETTINGS).filter((s) => s !== setting);
  return others.find((other) => keysOf(settings[other]) === keys);
}

/** Saved hotkeys that have the keys of one before them, which is the one that gets them. */
export function hotkeyProblems(settings: HotkeySettings): { setting: HotkeySetting; same: HotkeySetting }[] {
  const order = Object.values(HOTKEY_SETTINGS);
  return order.flatMap((setting, i) => {
    const keys = keysOf(settings[setting]);
    const same = order.slice(0, i).find((before) => keys !== undefined && keysOf(settings[before]) === keys);
    return same === undefined ? [] : [{ setting, same }];
  });
}

/** A key press in a hotkey field, as KeyboardEvent gives it. */
export type KeyPress = {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
};

// By where the key is (KeyboardEvent.code), never by what it types: Option changes the character on macOS.
const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};
const MODIFIER_CODE = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

function keyOfCode(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  if (FUNCTION_KEY.test(code)) return code.toUpperCase();
  return CODE_KEYS[code];
}

/**
 * The hotkey a press makes, in the spelling the settings keep (Control+Alt+R; Command on macOS and Super elsewhere
 * for the Meta key). 'wait': only modifiers so far. 'unusable': a key a hotkey cannot have.
 */
export function pressedKeys(press: KeyPress, platform: string): { keys: string } | 'wait' | 'unusable' {
  if (MODIFIER_CODE.test(press.code)) return 'wait';
  const key = keyOfCode(press.code);
  if (key === undefined) return 'unusable';
  const modifiers = [
    ...(press.ctrlKey ? ['Control'] : []),
    ...(press.altKey ? ['Alt'] : []),
    ...(press.shiftKey ? ['Shift'] : []),
    ...(press.metaKey ? [platform === 'darwin' ? 'Command' : 'Super'] : []),
  ];
  return { keys: [...modifiers, key].join('+') };
}
