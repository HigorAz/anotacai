import { describe, expect, test } from 'vitest';
import {
  accessOf,
  keysOf,
  pasteResultOf,
  TEST_DELAY_MS,
  TEST_SENTENCE,
} from '../../../src/core/dictation/setup.ts';
import { createDictationSetup } from '../../../src/main/dictationSetup.ts';

describe("the helper's answers", () => {
  test('accessibility', () => {
    expect(accessOf('{"trusted":true}\n')).toBe('allowed');
    expect(accessOf('{"trusted":false}')).toBe('not-allowed');
    for (const answer of ['', 'x', '{}', '[]', '{"trusted":"yes"}', '{"error":"unknown-command"}'])
      expect(accessOf(answer), answer).toBe('unknown');
  });

  test('paste', () => {
    expect(pasteResultOf('{"pasted":true,"restored":true}')).toBe('pasted');
    expect(pasteResultOf('{"onClipboard":true,"pasted":false,"reason":"not-trusted"}')).toBe('not-trusted');
    expect(pasteResultOf('{"pasted":false,"reason":"secure-input"}')).toBe('secure-input');
    // The key script of Windows: a window that runs as administrator, and PowerShell restricted.
    expect(pasteResultOf('{"onClipboard":true,"pasted":false,"reason":"elevated"}\r\n')).toBe('elevated');
    expect(pasteResultOf('{"error":"restricted"}')).toBe('no-keys');
    expect(pasteResultOf('{"pasted":false,"reason":"bad-text"}')).toBe('failed');
    for (const answer of [
      '',
      '{}',
      '{"pasted":false}',
      '{"pasted":false,"reason":"other"}',
      '{"error":"bad-arguments"}',
    ])
      expect(pasteResultOf(answer), answer).toBe('failed');
  });
});

test('the key script of Windows says whether it can run', () => {
  expect(keysOf('{"ok":true}\r\n')).toBe(true);
  for (const answer of ['', '{}', '{"ok":"yes"}', '{"error":"restricted"}'])
    expect(keysOf(answer), answer).toBe(false);
});

function world(platform = 'darwin', answers: Record<string, string | Error> = {}, hold?: boolean) {
  const runs: { args: string[]; input?: string }[] = [];
  const waits: number[] = [];
  const logs: string[] = [];
  let release = () => {};
  const setup = createDictationSetup({
    platform,
    run: async (args, input) => {
      runs.push({ args, ...(input !== undefined && { input }) });
      const answer = answers[args.join(' ')] ?? '{}';
      if (answer instanceof Error) throw answer;
      return answer;
    },
    wait: (ms) => {
      waits.push(ms);
      return new Promise<void>((r) => {
        release = r;
      });
    },
    log: (line) => logs.push(line),
    ...(hold !== undefined && { hold: () => hold }),
  });
  return { setup, runs, waits, logs, release: () => release() };
}

describe('the Dictation page', () => {
  test('on macOS the state is read from the helper', async () => {
    const w = world('darwin', { 'accessibility status': '{"trusted":false}' });
    expect(await w.setup.status()).toEqual({ supported: true, accessibility: 'not-allowed' });
    expect(w.runs).toEqual([{ args: ['accessibility', 'status'] }]);
  });

  test('Allow asks macOS, then reads the state again', async () => {
    const w = world('darwin', { 'accessibility status': '{"trusted":true}' });
    expect(await w.setup.allow()).toEqual({ supported: true, accessibility: 'allowed' });
    expect(w.runs.map((r) => r.args.join(' '))).toEqual(['accessibility request', 'accessibility status']);
  });

  test('a helper that fails is unknown, logged by code only', async () => {
    const w = world('darwin', { 'accessibility status': new Error('helper: crashed') });
    expect(await w.setup.status()).toEqual({ supported: true, accessibility: 'unknown' });
    expect(w.logs).toEqual(['dictation: status failed']);
  });

  test('Test paste waits for a click into a field, then types the fixed sentence through stdin', async () => {
    const w = world('darwin', { paste: '{"pasted":true,"restored":true}' });
    const done = w.setup.testPaste();
    await Promise.resolve();
    expect(w.waits).toEqual([TEST_DELAY_MS]);
    expect(w.runs).toEqual([]);
    // A second press while the first waits is the same test.
    const again = w.setup.testPaste();
    w.release();
    expect(await done).toBe('pasted');
    expect(await again).toBe('pasted');
    expect(w.runs).toEqual([{ args: ['paste'], input: TEST_SENTENCE }]);
    expect(w.logs.join(' ')).not.toContain(TEST_SENTENCE);
  });

  test('a paste refused or failed says why', async () => {
    const refused = world('darwin', { paste: '{"pasted":false,"reason":"not-trusted","onClipboard":true}' });
    const a = refused.setup.testPaste();
    await Promise.resolve();
    refused.release();
    expect(await a).toBe('not-trusted');
    const broken = world('darwin', { paste: new Error('helper: timeout') });
    const b = broken.setup.testPaste();
    await Promise.resolve();
    broken.release();
    expect(await b).toBe('failed');
    expect(broken.logs).toEqual(['dictation: test paste failed']);
  });

  test('on Windows nothing is asked of the owner: the page is told what the key script can do', async () => {
    const w = world('win32', { check: '{"ok":true}' }, true);
    const view = { supported: true, accessibility: 'not-needed', keys: true, hold: true };
    expect(await w.setup.status()).toEqual(view);
    // Allow has nothing to ask there.
    expect(await w.setup.allow()).toEqual(view);
    expect(w.runs.map((r) => r.args.join(' '))).toEqual(['check', 'check']);
  });

  test('on Windows a script that cannot run, and a key held without its release, are said', async () => {
    const restricted = world('win32', { check: '{"error":"restricted"}' }, false);
    expect(await restricted.setup.status()).toMatchObject({ keys: false, hold: false });
    const missing = world('win32', { check: new Error('helper: ENOENT') });
    expect(await missing.setup.status()).toMatchObject({ supported: true, keys: false, hold: false });
    expect(missing.logs).toEqual(['dictation: the key script could not be run']);
  });

  test('on Windows Test paste types through the script, and says when a window refuses or nothing can run', async () => {
    const results: string[] = [];
    for (const answer of [
      '{"pasted":true,"restored":true}',
      '{"pasted":false,"reason":"elevated","onClipboard":true}',
      new Error('helper: ENOENT'),
    ]) {
      const w = world('win32', { paste: answer });
      const done = w.setup.testPaste();
      await Promise.resolve();
      w.release();
      results.push(await done);
      expect(w.runs).toEqual([{ args: ['paste'], input: TEST_SENTENCE }]);
    }
    expect(results).toEqual(['pasted', 'elevated', 'no-keys']);
  });

  test('on other systems nothing is run', async () => {
    const w = world('linux');
    expect(await w.setup.status()).toEqual({ supported: false, accessibility: 'unknown' });
    expect(await w.setup.allow()).toEqual({ supported: false, accessibility: 'unknown' });
    expect(await w.setup.testPaste()).toBe('unsupported');
    expect(w.runs).toEqual([]);
    expect(w.waits).toEqual([]);
  });
});
