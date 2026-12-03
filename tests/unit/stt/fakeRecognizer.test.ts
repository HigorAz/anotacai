import { expect, test } from 'vitest';
import { wordStarts } from '../../../src/core/stt/wordTimes.ts';
import { FAKE_TEXT, fakeModel, fakePrint } from '../../../src/stt/fakeRecognizer.ts';

const tone = (hz: number, seconds: number) =>
  Float32Array.from({ length: 16_000 * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 16_000));

test('the recognizer of the test build tells the two test tones apart', async () => {
  const model = await fakeModel();
  expect((await model.recognize(tone(440, 1))).text).toBe(FAKE_TEXT.me);
  expect((await model.recognize(tone(1000, 1))).text).toBe(FAKE_TEXT.others);
  expect(await model.recognize(new Float32Array(16_000))).toEqual({ text: '' });
});

test('it tells a time for each word, spread over the sound it heard, so the test build has word times', async () => {
  const model = await fakeModel();
  const said = await model.recognize(tone(1000, 4));
  // 'good morning, we can start the meeting now': eight words over four seconds.
  expect(said.tokens).toEqual([' good', ' morning,', ' we', ' can', ' start', ' the', ' meeting', ' now']);
  expect(said.times).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
  expect(wordStarts(FAKE_TEXT.others, said.tokens, said.times, 4)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
});

test('its detector hears a tone and not silence', async () => {
  const detector = (await fakeModel()).detector();
  expect(detector.accept(tone(440, 1).subarray(0, 512))).toBe(true);
  expect(detector.accept(new Float32Array(512))).toBe(false);
});

test('the test build has a voice print too: one voice for each pitch, none for silence', async () => {
  const system = await fakePrint(tone(1000, 3));
  expect(system).toHaveLength(8);
  expect(await fakePrint(tone(1000, 1))).toEqual(system);
  // Another pitch is another voice: nothing alike.
  const other = (await fakePrint(tone(2600, 3))) ?? [];
  expect(other).not.toEqual(system);
  expect(other.reduce((sum, x, i) => sum + x * (system?.[i] ?? 0), 0)).toBe(0);
  expect(await fakePrint(new Float32Array(16_000))).toBeUndefined();
});

test('a tone is one voice however its pitch is counted: the test tones are in the middle of a band', async () => {
  // Counted over pieces of different lengths, 1000 Hz comes out a little under or over 1000.
  const voices = new Set<string>();
  for (const sec of [0.7, 1.072, 2.7356, 2.99975, 3, 8.2])
    voices.add(JSON.stringify(await fakePrint(tone(1000, sec))));
  // As the capture hears it, a little off: a piece that begins or ends inside a wave counts one more or one less.
  for (const hz of [985, 998, 1003, 1015]) voices.add(JSON.stringify(await fakePrint(tone(hz, 3))));
  expect(voices.size).toBe(1);
  const mic = new Set<string>();
  for (const sec of [0.7, 1.072, 2.7356, 3]) mic.add(JSON.stringify(await fakePrint(tone(440, sec))));
  expect(mic.size).toBe(1);
  expect([...mic][0]).not.toBe([...voices][0]);
});
