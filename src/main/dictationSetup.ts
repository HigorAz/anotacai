import {
  accessOf,
  type DictationView,
  keysOf,
  type PasteResult,
  pasteResultOf,
  TEST_DELAY_MS,
  TEST_SENTENCE,
} from '../core/dictation/setup.ts';

// The Dictation page's three buttons, through the macOS helper: read whether Accessibility is allowed, ask macOS to
// ask the owner, and type the test sentence after a moment to click into a field. On Windows nothing is asked of
// the owner: the page is told whether the key script can run and whether the key is held with its release, and
// the test types through the script. On other systems nothing is run. One test at a time: a second press while
// one waits gets the same answer. Only codes are logged, never the sentence.

export type DictationSetupDeps = {
  platform: string;
  /** The helper (the key script on Windows), once per call; `input` goes to its stdin (core/helper/runner.ts). */
  run(args: string[], input?: string): Promise<string>;
  /** On Windows: whether the dictation key is held with its release now. */
  hold?(): boolean;
  wait(ms: number): Promise<void>;
  log(line: string): void;
};

export function createDictationSetup(deps: DictationSetupDeps) {
  const windows = deps.platform === 'win32';
  const supported = deps.platform === 'darwin' || windows;
  let testing: Promise<PasteResult> | undefined;

  async function status(): Promise<DictationView> {
    if (!supported) return { supported, accessibility: 'unknown' };
    if (windows) {
      const hold = deps.hold?.() ?? false;
      try {
        return { supported, accessibility: 'not-needed', keys: keysOf(await deps.run(['check'])), hold };
      } catch {
        deps.log('dictation: the key script could not be run');
        return { supported, accessibility: 'not-needed', keys: false, hold };
      }
    }
    try {
      return { supported, accessibility: accessOf(await deps.run(['accessibility', 'status'])) };
    } catch {
      deps.log('dictation: status failed');
      return { supported, accessibility: 'unknown' };
    }
  }

  async function test(): Promise<PasteResult> {
    await deps.wait(TEST_DELAY_MS);
    try {
      return pasteResultOf(await deps.run(['paste'], TEST_SENTENCE));
    } catch {
      deps.log('dictation: test paste failed');
      // On Windows a script that cannot be started at all is one that cannot be run here.
      return windows ? 'no-keys' : 'failed';
    }
  }

  return {
    status,
    async allow(): Promise<DictationView> {
      if (!supported || windows) return status();
      try {
        await deps.run(['accessibility', 'request']);
      } catch {
        deps.log('dictation: request failed');
      }
      return status();
    },
    testPaste(): Promise<PasteResult> {
      if (!supported) return Promise.resolve('unsupported');
      testing ??= test().finally(() => {
        testing = undefined;
      });
      return testing;
    },
  };
}
