import { describe, expect, test, vi } from 'vitest';
import {
  CaptureHealth,
  HEALTH_CHECK_MS,
  type HealthVerdict,
  NO_FRAMES_MS,
} from '../../../src/core/recording/captureHealth.ts';
import { CaptureLanes } from '../../../src/core/recording/captureLanes.ts';
import type { Channel } from '../../../src/shared/types.ts';

// The page as the rule sees it: a clock, the worklet's lanes that make the chunks (the real producer), a render
// block of 480 frames at 48 kHz (ten ms; the browser's quantum is 128, the lanes take any length), and a check
// once a second. What a stream gives is what its input holds: a
// live stream gives frames (zeros when nothing plays), a dead one an empty input, as a source node of an ended
// track does.
vi.setConfig({ testTimeout: 60_000 }); // minutes of frames, at the background priority of a busy machine

const RATE = 48_000;
const QUANTUM = 480;

type Input = 'tone' | 'zeros' | 'none';

function page() {
  const health = new CaptureHealth();
  let now = 0;
  let frame = 0;
  const inputs: Record<Channel, Input> = { me: 'tone', others: 'tone' };
  const ended: Record<Channel, boolean> = { me: false, others: false };
  const ends: Record<Channel, number> = { me: 0, others: 0 }; // where each side's chunks reach on the clock
  const lanes = new CaptureLanes(RATE, (chunk) => {
    ends[chunk.channel] = Math.max(ends[chunk.channel], chunk.at.offset + chunk.pcm.length);
    health.frames(chunk.channel, now);
  });
  const verdicts: HealthVerdict[] = [];
  let held = false;
  health.start();
  lanes.begin('me', { run: 0, offset: 0 }, 0);
  lanes.begin('others', { run: 0, offset: 0 }, 0);
  health.opened('others', now);

  const block = (input: Input): Float32Array[] => {
    if (input === 'none') return [];
    const out = new Float32Array(QUANTUM);
    if (input === 'tone') for (let i = 0; i < QUANTUM; i++) out[i] = 0.3 * Math.sin((frame + i) / 7);
    return [out];
  };
  // ms of the page running: frames on the audio clock, a check each HEALTH_CHECK_MS.
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 1000 / (RATE / QUANTUM)) {
      const before = now;
      now += 1000 / (RATE / QUANTUM);
      if (!held) for (const c of ['me', 'others'] as const) lanes.push(c, block(inputs[c]), frame);
      frame += QUANTUM;
      if (Math.floor(now / HEALTH_CHECK_MS) > Math.floor(before / HEALTH_CHECK_MS))
        verdicts.push(...health.check(now, (c) => ended[c]));
    }
  };
  return {
    health,
    ends,
    /** What the lanes still hold, given. */
    flush: () => lanes.hold(),
    inputs,
    ended,
    verdicts,
    run,
    get now() {
      return now;
    },
    // Time passes with nothing running at all (the machine slept and the page with it).
    skip(ms: number) {
      now += ms;
    },
    pause() {
      held = true;
      lanes.hold();
      health.hold();
    },
    resume() {
      held = false;
      lanes.resume({ run: 1, offset: 0 }, frame);
      health.release(now);
    },
    // What the page does with a 'rebuild': the stream closed and opened again.
    rebuild(c: Channel, input: Input = 'tone') {
      health.closed(c);
      inputs[c] = input;
      ended[c] = false;
      health.opened(c, now);
    },
  };
}

describe('a dead stream', () => {
  test('a track that ended is found at the next check and is to be rebuilt', () => {
    const p = page();
    p.run(3000);
    expect(p.verdicts).toEqual([]);
    p.ended.others = true;
    p.inputs.others = 'none';
    p.run(HEALTH_CHECK_MS);
    expect(p.verdicts).toEqual([{ channel: 'others', fault: 'ended', step: 'rebuild' }]);
  });

  test('a stream that gives no frames at all is dead after NO_FRAMES_MS, not before', () => {
    const p = page();
    p.run(2000);
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS - HEALTH_CHECK_MS);
    expect(p.verdicts).toEqual([]);
    p.run(2 * HEALTH_CHECK_MS);
    expect(p.verdicts).toEqual([{ channel: 'others', fault: 'no-frames', step: 'rebuild' }]);
  });

  test('it is told once: nothing more until the stream is opened again', () => {
    const p = page();
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS * 4);
    expect(p.verdicts).toHaveLength(1);
  });

  test('rebuilt once: a stream that works after it is left alone', () => {
    const p = page();
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS + 1500);
    p.rebuild('others');
    p.run(60_000);
    expect(p.verdicts.map((v) => v.step)).toEqual(['rebuild']);
    expect(p.health.faults.others).toBe(1);
  });

  test('a second fault in the recording is to be reported, once, and never rebuilt', () => {
    const p = page();
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS + 1500);
    p.rebuild('others', 'none'); // opened again, and dead again
    p.run(NO_FRAMES_MS * 6);
    expect(p.verdicts).toEqual([
      { channel: 'others', fault: 'no-frames', step: 'rebuild' },
      { channel: 'others', fault: 'no-frames', step: 'report' },
    ]);
    // A stream a wake opens again, which dies once more, is reported again and still not rebuilt.
    p.rebuild('others');
    p.ended.others = true;
    p.run(HEALTH_CHECK_MS);
    expect(p.verdicts.at(-1)).toEqual({ channel: 'others', fault: 'ended', step: 'report' });
  });

  test('a new recording starts with no faults', () => {
    const p = page();
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS + 1500);
    p.health.start();
    p.rebuild('others', 'none');
    p.run(NO_FRAMES_MS + 1500);
    expect(p.verdicts.map((v) => v.step)).toEqual(['rebuild', 'rebuild']);
  });

  test('only a stream that is watched: one that was closed on purpose is not dead', () => {
    const p = page();
    p.health.closed('others');
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS * 3);
    expect(p.verdicts).toEqual([]);
  });
});

describe('the clock', () => {
  test('a rebuild keeps both sides on one clock: they reach the same place after it', () => {
    const p = page();
    p.run(2000);
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS + 1500);
    p.rebuild('others');
    p.run(3000);
    p.flush();
    expect(p.ends.me).toBeGreaterThan(16_000 * 9);
    expect(Math.abs(p.ends.me - p.ends.others)).toBeLessThanOrEqual(2);
  });
});

describe('what does not count', () => {
  test('a healthy quiet track, frames of exact zero for minutes, is left alone', () => {
    const p = page();
    p.inputs.others = 'zeros';
    p.run(2 * 60_000);
    expect(p.verdicts).toEqual([]);
  });

  test('a pause: no frames while held, however long, and the window starts again at the resume', () => {
    const p = page();
    p.run(1000);
    p.pause();
    p.run(10 * NO_FRAMES_MS);
    expect(p.verdicts).toEqual([]);
    p.resume();
    p.run(NO_FRAMES_MS * 2);
    expect(p.verdicts).toEqual([]);
  });

  test('a sleep the page did not run through: the late check starts the windows again', () => {
    const p = page();
    p.run(1000);
    // The streams gave nothing more as the machine went to sleep, and at the wake the page runs again a moment
    // before they give frames.
    p.inputs.others = 'none';
    p.run(20);
    p.skip(30 * 60_000);
    p.run(1500);
    p.inputs.others = 'tone';
    p.run(3000);
    expect(p.verdicts).toEqual([]);
  });

  test('after a resume a stream that stays dead is still found', () => {
    const p = page();
    p.pause();
    p.run(2000);
    p.resume();
    p.inputs.others = 'none';
    p.run(NO_FRAMES_MS + 1500);
    expect(p.verdicts).toEqual([{ channel: 'others', fault: 'no-frames', step: 'rebuild' }]);
  });
});
