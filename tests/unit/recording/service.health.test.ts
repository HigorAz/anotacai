import { describe, expect, test, vi } from 'vitest';
import { REQUEST, settled, World } from './fakes.ts';

// What the recording service does with what the capture window found of a dead stream (captureHealth.ts), and
// the counts of levels a recording ends with (levelCounts.ts).

vi.setConfig({ testTimeout: 120_000 });

const SEC = 16_000;

async function recording(): Promise<World> {
  const w = new World();
  expect(await w.service.start(REQUEST)).toEqual({ ok: true, sessionId: 's1' });
  await settled();
  return w;
}

const healthOf = (w: World) => w.events.flatMap((e) => (e.type === 'health' ? [e] : []));

describe('a dead stream the window found', () => {
  test('rebuilt: told with its count, and nothing else changes', async () => {
    const w = await recording();
    await w.record(1000);
    w.source.health('others', 'no-frames', 'rebuilt');
    await w.record(1000);
    expect(healthOf(w)).toEqual([
      { type: 'health', sessionId: 's1', channel: 'others', fault: 'no-frames', step: 'rebuilt', count: 1 },
    ]);
    expect(w.source.calls.filter((c) => c.startsWith('reacquire'))).toEqual([]);
    expect(w.service.status().lost).toEqual([]);
  });

  test('again: handed to the reacquires as any ended stream, and lost only when they run out', async () => {
    const w = await recording();
    await w.record(1000);
    w.source.health('others', 'ended', 'rebuilt');
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.health('others', 'ended', 'again');
    await w.record(30_000);
    expect(healthOf(w).map((e) => [e.step, e.count])).toEqual([
      ['rebuilt', 1],
      ['again', 2],
    ]);
    // As main did for every end of the system audio: three tries, then lost and warned.
    expect(w.source.calls.filter((c) => c === 'reacquire others')).toHaveLength(3);
    expect(w.warnings).toEqual([{ code: 'channelLost', sessionId: 's1' }]);
    expect(w.service.status().lost).toEqual(['others']);
    await w.stop();
    await settled();
    // The microphone goes on, and the file of the other side keeps its length with silence.
    const [me, others] = (['me', 'others'] as const).map((c) => w.last.sinks[c]?.samplesWritten() ?? 0);
    expect(others).toBe(me);
    expect(me).toBeGreaterThan(31 * SEC);
  });

  test('again, and the reacquire works: the side comes back, as after any end', async () => {
    const w = await recording();
    await w.record(1000);
    w.source.health('others', 'ended', 'again');
    await w.record(5000);
    expect(w.source.calls.filter((c) => c === 'reacquire others')).toHaveLength(1);
    expect(w.service.status().lost).toEqual([]);
  });

  test('only the watched side, and each step once: a page that says it over and over is heard once', async () => {
    const w = await recording();
    await w.record(1000);
    w.source.health('me', 'ended', 'rebuilt');
    for (let i = 0; i < 50; i++) w.source.health('others', 'no-frames', 'rebuilt');
    await w.record(1000);
    expect(healthOf(w).map((e) => [e.channel, e.step, e.count])).toEqual([['others', 'rebuilt', 1]]);
    expect(w.service.status().lost).toEqual([]);
  });

  test('a recording that is over hears nothing more of it', async () => {
    const w = await recording();
    await w.record(1000);
    await w.stop();
    w.source.health('others', 'no-frames', 'rebuilt');
    expect(healthOf(w)).toEqual([]);
  });
});

describe('the levels of a recording', () => {
  test('its end carries the seconds per band of each side', async () => {
    const w = await recording();
    await w.record(5000);
    await w.stop();
    await settled();
    w.stt[0]?.answer.resolve(); // the transcription ends it
    await settled();
    const ended = w.events.flatMap((e) => (e.type === 'ended' ? [e] : []));
    expect(ended).toHaveLength(1);
    const levels = ended[0]?.levels;
    // The fake source's samples are never zero and loud: every second of both sides is audible.
    const total = (c: 'me' | 'others') => Object.values(levels?.[c] ?? {}).reduce((a, b) => a + b, 0);
    expect(levels?.me.audible).toBeGreaterThan(4);
    expect(levels?.others.audible).toBeGreaterThan(4);
    expect(total('me')).toBe(levels?.me.audible);
    expect(levels?.others.zero).toBe(0);
  });
});
