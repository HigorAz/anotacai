import { expect, test } from 'vitest';
import { SessionAudio } from '../../../src/core/recording/sessionAudio.ts';
import { TUNING } from '../../../src/core/recording/timeline.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { FakeSink, World } from './fakes.ts';

const SEC = 16_000;

function make() {
  let now = 70_000;
  const heard: [Partial<Record<Channel, number>>, number][] = [];
  const audio = new SessionAudio(
    TUNING,
    () => now,
    (level, at) => heard.push([level, at]),
  );
  const sinks = new Map<Channel, FakeSink>();
  audio.open((c) => {
    const sink = new FakeSink(new World(), c);
    sinks.set(c, sink);
    return sink;
  });
  const second = (c: Channel, value = 16_384) => {
    const at = audio.position();
    audio.add(c, new Int16Array(SEC).fill(value), { ...at, offset: at.offset - SEC });
  };
  const pass = (ms: number) => {
    now += ms;
  };
  return { audio, heard, sinks, second, pass };
}

test('levels come with the time since the start, pauses included', () => {
  const { audio, heard, second, pass } = make();
  pass(1000);
  second('me');
  second('others', 0);
  audio.pump(2);
  audio.hold(); // a pause: the clock stops, then nothing more comes
  audio.seal();
  audio.pump(2);
  pass(10_000);
  audio.release();
  pass(1000);
  second('me', 8192);
  second('others', 0);
  audio.pump(2);
  pass(2000);
  second('others', 8192); // a second with nothing before it
  audio.setDown('me', true);
  audio.pump(2);
  expect(heard).toEqual([
    [{ me: 0.5, others: 0 }, 1],
    [{ me: 0.25, others: 0 }, 12],
    [{ others: 0.25 }, 14],
  ]);
});

test('pump waits for a block and then writes as many appends as it is told', () => {
  const { audio, sinks, pass } = make();
  const written = () => [...sinks.values()].map((x) => x.samplesWritten() / SEC);
  audio.setDown('me', true);
  audio.setDown('others', true);
  pass(999);
  expect(audio.pump(2)).toBe(false);
  expect(written()).toEqual([0, 0]);
  pass(1);
  expect(audio.pump(2)).toBe(false);
  expect(written()).toEqual([1, 1]);
  pass(11_000);
  expect(audio.pump(1)).toBe(true);
  expect(written()).toEqual([6, 1]);
  expect(audio.pump(1)).toBe(true);
  expect(written()).toEqual([6, 6]);
  expect(audio.pump(2)).toBe(true);
  expect(written()).toEqual([11, 11]);
  expect(audio.pump(2)).toBe(false);
  expect(written()).toEqual([12, 12]);
});

test('what is sealed is written without a block being full, and nothing gets in before it', () => {
  const { audio, sinks, pass } = make();
  pass(300);
  audio.add('me', new Int16Array(1600).fill(5), { run: 1, offset: 0 });
  expect(audio.unwritten()).toBe(false);
  audio.seal();
  expect(audio.unwritten()).toBe(true);
  audio.add('others', new Int16Array(1600).fill(5), { run: 1, offset: 4000 });
  expect(audio.refused()).toBe(800);
  expect(audio.pump(1)).toBe(true);
  expect(audio.unwritten()).toBe(true);
  expect(audio.pump(1)).toBe(false);
  expect(audio.unwritten()).toBe(false);
  expect(sinks.get('me')?.all()).toEqual(new Int16Array(4800).fill(5, 0, 1600));
  expect(sinks.get('others')?.all()).toEqual(new Int16Array(4800));
});

test('what is in memory counts until it is in both files', () => {
  const { audio, second, pass } = make();
  pass(2000);
  expect(audio.waiting()).toBe(0);
  second('me');
  second('others');
  expect(audio.waiting()).toBe(SEC);
  audio.flush();
  audio.pump(1);
  expect(audio.waiting()).toBe(2 * SEC); // the silence before it is part of the block
  audio.pump(1);
  expect(audio.waiting()).toBe(0);
});

test('a flush asks for what is ready, not for what one channel is behind', () => {
  const { audio, sinks, pass } = make();
  pass(500);
  audio.add('me', new Int16Array(8000).fill(5), { run: 1, offset: 0 });
  audio.add('others', new Int16Array(4000).fill(5), { run: 1, offset: 0 });
  expect(audio.pump(2)).toBe(false);
  audio.flush();
  audio.pump(2);
  expect([...sinks.values()].map((x) => x.samplesWritten())).toEqual([4000, 4000]);
});

test('a chunk of one sample is heard, at its place', () => {
  const { audio, pass } = make();
  pass(1000);
  expect(audio.add('me', new Int16Array(1).fill(5), { run: 1, offset: 100 })).toBe(100);
  expect(audio.heardTo('me')).toBe(101);
});

test('a chunk of another run is not taken', () => {
  const { audio, pass } = make();
  pass(1000);
  audio.add('me', new Int16Array(SEC).fill(1), { run: 2, offset: 0 });
  expect(audio.position()).toEqual({ run: 1, offset: SEC });
  audio.add('me', new Int16Array(2 * SEC).fill(1), { run: 1, offset: 0 });
  expect(audio.position('me')).toEqual({ run: 1, offset: 2 * SEC });
  expect(audio.position('others')).toEqual({ run: 1, offset: SEC });
});

test('a pump asked for from inside an append writes nothing and says that more waits', () => {
  const { audio, heard, sinks, second, pass } = make();
  const inner: boolean[] = [];
  const others = sinks.get('others');
  if (!others) throw new Error('no sink');
  // As the test driver's inspector did on 2026-11-27: a call into the service while others' half is appended.
  others.onAppend = () => {
    if (inner.length === 0) inner.push(audio.pump(2));
  };
  pass(1000);
  second('me');
  second('others');
  expect(audio.pump(2)).toBe(false);
  expect(inner).toEqual([true]);
  pass(1000);
  second('me');
  second('others');
  expect(audio.pump(2)).toBe(false);
  expect([...sinks.values()].map((x) => x.samplesWritten() / SEC)).toEqual([2, 2]);
  expect(heard).toHaveLength(2); // each block once
});

test('what is sealed while a pump writes is still to be written when it returns', () => {
  const { audio, sinks, second, pass } = make();
  const me = sinks.get('me');
  if (!me) throw new Error('no sink');
  pass(1000);
  second('me');
  second('others');
  pass(500);
  // A stop that comes from inside the write: the half second captured since is sealed past where it writes to.
  let sealed = false;
  me.onAppend = () => {
    if (sealed) return;
    sealed = true;
    audio.seal();
  };
  expect(audio.pump(2)).toBe(true);
  me.onAppend = () => {};
  while (audio.pump(2));
  expect([...sinks.values()].map((x) => x.samplesWritten() / SEC)).toEqual([1.5, 1.5]);
});
