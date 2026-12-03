import { describe, expect, test } from 'vitest';
import { createHealthTeller, REBUILT_TEXT } from '../../../src/core/recording/healthNotice.ts';
import type { ServiceEvent } from '../../../src/core/recording/service.ts';

const health = (step: 'rebuilt' | 'failed' | 'again', count: number, sessionId = 's1'): ServiceEvent => ({
  type: 'health',
  sessionId,
  channel: 'others',
  fault: 'ended',
  step,
  count,
});

describe('a dead stream, told', () => {
  test('started again: told once in a recording; every step in the log, codes and counts only', () => {
    const told: string[] = [];
    const logged: string[] = [];
    const hear = createHealthTeller({ notify: (t) => told.push(t), log: (l) => logged.push(l) });
    hear(health('rebuilt', 1));
    hear(health('again', 2));
    hear(health('rebuilt', 3)); // a page that says it again is not told twice
    expect(told).toEqual([REBUILT_TEXT]);
    expect(logged).toEqual([
      'capture health others ended rebuilt 1',
      'capture health others ended again 2',
      'capture health others ended rebuilt 3',
    ]);
    hear(health('rebuilt', 1, 's2'));
    expect(told).toEqual([REBUILT_TEXT, REBUILT_TEXT]);
  });

  test("not started again: nothing here; the loss is the notice desk's, once the reacquires ran out", () => {
    const told: string[] = [];
    const hear = createHealthTeller({ notify: (t) => told.push(t), log: () => {} });
    hear(health('failed', 1));
    hear(health('again', 2));
    expect(told).toEqual([]);
  });

  test('a notification that cannot be shown changes nothing', () => {
    const hear = createHealthTeller({
      notify: () => {
        throw new Error('no notifications');
      },
      log: () => {},
    });
    expect(() => hear(health('rebuilt', 1))).not.toThrow();
  });
});
