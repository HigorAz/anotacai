// What the Dictation page of the settings shows and does before there is any dictation: whether macOS allows
// Anotaçaí Accessibility, which the paste of dictated text needs there (Windows asks nothing), and a test that
// types one fixed sentence. The answers of the macOS helper and of the Windows key script are read here; anything
// that is not one of them counts as unknown or failed.

/** `not-needed`: Windows, which asks no permission to type into another app. */
export type AccessState = 'allowed' | 'not-allowed' | 'unknown' | 'not-needed';
/**
 * `supported`: macOS and Windows. `keys`, on Windows only: whether the key script can run on this computer
 * (an organization may restrict PowerShell); without it nothing is typed, and the text is left on the clipboard.
 * `hold`, on Windows only: the dictation key is held with its release, so holding it to talk works; false when
 * only a tap can be told.
 */
export type DictationView = {
  supported: boolean;
  accessibility: AccessState;
  keys?: boolean;
  hold?: boolean;
};
/**
 * `elevated`: the window in front runs as administrator, where Windows lets no other app type. `no-keys`: the
 * key script of Windows could not be run. In both the text is on the clipboard.
 */
export type PasteResult =
  | 'pasted'
  | 'not-trusted'
  | 'secure-input'
  | 'elevated'
  | 'no-keys'
  | 'failed'
  | 'unsupported';

/** What Test paste types. Never anything the owner said. */
export const TEST_SENTENCE = 'Anotaçaí can type here.';
/** Time to click into a text field after Test paste. */
export const TEST_DELAY_MS = 3000;

function parsed(answer: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(answer);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The answer of `accessibility status` or `accessibility request`. */
export function accessOf(answer: string): AccessState {
  const trusted = parsed(answer)?.trusted;
  if (trusted === true) return 'allowed';
  if (trusted === false) return 'not-allowed';
  return 'unknown';
}

/** The answer of `paste`. */
export function pasteResultOf(answer: string): PasteResult {
  const value = parsed(answer);
  if (value?.pasted === true) return 'pasted';
  if (
    value?.pasted === false &&
    (value.reason === 'not-trusted' || value.reason === 'secure-input' || value.reason === 'elevated')
  )
    return value.reason;
  // The key script says so itself when PowerShell is restricted.
  if (value?.error === 'restricted') return 'no-keys';
  return 'failed';
}

/** The answer of the Windows key script's `check`: whether it can run on this computer. */
export function keysOf(answer: string): boolean {
  return parsed(answer)?.ok === true;
}
