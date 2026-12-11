import { describe, expect, test } from 'vitest';
import {
  createDictation,
  HOLD_MS,
  MAX_MS,
  recordingRefusesDictation,
} from '../../../../src/core/dictation/controller.ts';

function world(recording = false) {
  let now = 0;
  const timers = new Map<number, { at: number; action: () => void }>();
  let n = 0;
  const calls: string[] = [];
  let busy = recording;
  const d = createDictation({
    timers: {
      set: (action, ms) => {
        timers.set(++n, { at: now + ms, action });
        return n;
      },
      clear: (t) => void timers.delete(t as number),
    },
    now: () => now,
    recording: () => busy,
    begin: () => calls.push('begin'),
    end: (keep) => calls.push(keep ? 'end keep' : 'end drop'),
    refuse: (code) => calls.push(`refuse ${code}`),
    changed: (phase) => calls.push(`phase ${phase}`),
  });
  const pass = (ms: number) => {
    now += ms;
    for (const [k, t] of [...timers]) {
      if (t.at > now) continue;
      timers.delete(k);
      t.action();
    }
  };
  return { d, calls, pass, record: (on: boolean) => (busy = on) };
}

describe('dictation: hold to talk, or tap to start and tap to stop', () => {
  test('a press held longer than the hold time talks until it is let go', () => {
    const w = world();
    w.d.down();
    w.pass(HOLD_MS + 500);
    w.d.up();
    expect(w.calls).toEqual(['begin', 'phase listening', 'end keep', 'phase transcribing']);
    w.d.finished();
    expect(w.d.phase()).toBe('idle');
    expect(w.calls.at(-1)).toBe('phase idle');
  });

  test('a tap starts it, and the next tap ends it; the up of that tap says nothing', () => {
    const w = world();
    w.d.down();
    w.pass(100);
    w.d.up();
    expect(w.d.phase()).toBe('listening');
    w.pass(5000);
    w.d.down();
    expect(w.calls).toEqual(['begin', 'phase listening', 'end keep', 'phase transcribing']);
    w.d.up();
    expect(w.calls).toHaveLength(4);
  });

  test('Escape drops what was said; nothing is typed', () => {
    const w = world();
    w.d.down();
    w.pass(1000);
    w.d.cancel();
    expect(w.calls).toEqual(['begin', 'phase listening', 'end drop', 'phase idle']);
    w.d.up();
    expect(w.calls).toHaveLength(4);
  });

  test('it ends by itself after the longest dictation, keeping what was said', () => {
    const w = world();
    w.d.down();
    w.pass(100);
    w.d.up();
    w.pass(MAX_MS);
    expect(w.calls).toEqual(['begin', 'phase listening', 'end keep', 'phase transcribing']);
    expect(MAX_MS).toBe(120_000);
  });

  test('refused while a recording runs, and a recording that starts drops it', () => {
    const busy = world(true);
    busy.d.down();
    expect(busy.calls).toEqual(['refuse recording']);
    expect(busy.d.phase()).toBe('idle');
    const w = world();
    w.d.down();
    w.d.recordingStarted();
    expect(w.calls).toEqual(['begin', 'phase listening', 'end drop', 'phase idle']);
  });

  test('a recording that records, starts or stops refuses it; a paused one does not, as nothing is heard then', () => {
    // RecordingStatus['state'], as service.shown() gives it.
    expect(recordingRefusesDictation('idle')).toBe(false);
    expect(recordingRefusesDictation('paused')).toBe(false);
    expect(recordingRefusesDictation('recording')).toBe(true);
    expect(recordingRefusesDictation('stopping')).toBe(true);
  });

  test('a press while the text is being made does nothing, and the cap timer is gone after an end', () => {
    const w = world();
    w.d.down();
    w.pass(1000);
    w.d.up();
    w.d.down();
    w.d.up();
    w.pass(MAX_MS * 2);
    expect(w.calls).toEqual(['begin', 'phase listening', 'end keep', 'phase transcribing']);
  });
});
