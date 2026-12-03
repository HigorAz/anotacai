import { expect, test } from 'vitest';
import {
  parseMeeting,
  readId,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import { storedId, writtenBytes } from '../../../../src/core/meetingFile/frontLimits.ts';
import type { MeetingFront, Person } from '../../../../src/shared/types.ts';
import { shown, sized } from '../../seeds.ts';
import { growsBy, HUGE_CHARACTERS, processorTime, randomFrom } from '../claude/nasty.ts';
import { hostile } from './frontSupport.ts';
import { FRONT } from './samples.ts';

// Seeded tests: full size with ANOTACAI_SEEDS set, fewer (never under 1,000 invites or texts) otherwise.
const TEXTS = sized(20_000, 2_000);
const INVITES = sized(3000, 1000);

const read = (text: string) => parseMeeting(text).front;

test(`the estimate of what a text takes is never too low (${shown(TEXTS)} seeded texts)`, () => {
  const random = randomFrom(64);
  for (let n = 0; n < TEXTS; n++) {
    const title = hostile(random, 6).slice(0, 200).toWellFormed();
    const text = serializeMeeting({ ...FRONT, title }, {});
    const line = /\ntitle: ?([^\n]*)\nstart: /.exec(text)?.[1] ?? '(not one line)';
    expect(writtenBytes(title), JSON.stringify(title)).toBeGreaterThanOrEqual(Buffer.byteLength(line));
  }
});

test(`no invite makes a file fail (${shown(INVITES)} seeded invites)`, () => {
  const random = randomFrom(3000);
  const some = <T>(make: () => T): T | undefined => (random() < 0.8 ? make() : undefined);
  for (let n = 0; n < INVITES; n++) {
    const huge = random() < 0.02;
    const text = (max = 8) =>
      huge && random() < 0.5 ? hostile(random, 8).repeat(2000) : hostile(random, max);
    const someone = (): Person => ({
      ...(random() < 0.8 ? { name: text() } : {}),
      ...(random() < 0.8 ? { email: text() } : {}),
    });
    const list = <T>(max: number, make: () => T) => Array.from({ length: Math.floor(random() * max) }, make);
    const front: MeetingFront = {
      ...FRONT,
      id: `${text()}:2026-11-24T18:00:00Z`,
      title: text(40),
      organizer: some(someone),
      attendees: list(huge ? 800 : 12, someone),
      join_url: some(() => `https://example.com/${text(40)}`),
      calendar_event_id: some(() => text() || 'x'),
      series_id: some(() => text() || 'x'),
      speakers: list(6, () => text() || 'x'),
      languages: list(4, () => text() || 'x'),
    };
    const seen = `invite ${n} ${JSON.stringify([front.id, front.title]).slice(0, 500)}`;
    let file = '';
    try {
      file = serializeMeeting(front, { Summary: 's' });
    } catch (e) {
      expect(`${e}`, seen).toBe('no error');
    }
    const kept = read(file);
    expect(kept.id, seen).toBe(storedId(front.id));
    expect(readId(file), seen).toEqual({ id: storedId(front.id), broken: false });
    expect(serializeMeeting(kept, { Summary: 's' }).replace(/\nattendees_total: \d+\n/, '\n'), seen).toBe(
      file.replace(/\nattendees_total: \d+\n/, '\n'),
    );
    if (n % 5 > 0) continue;
    // The invite comes again, changed or not, and later parts of the file are written.
    expect(read(updateFront(file, front)), seen).toEqual(kept);
    const next = updateFront(file, { attendees: list(12, someone), title: text(40), summary: 'done' });
    expect(read(next).summary, seen).toBe('done');
  }
}, 60_000);

test.each(HUGE_CHARACTERS)('many huge attendees take little time: %s', (_name, huge) => {
  const front = (count: number): MeetingFront => ({
    ...FRONT,
    title: huge,
    attendees: Array.from({ length: count }, (_, n) => ({ name: `${n}${huge}`, email: `${huge}${n}` })),
  });
  const [small, large] = [front(1000), front(4000)];
  expect(processorTime(() => serializeMeeting(large, {}))).toBeLessThan(2000);
  expect(growsBy(8, 1000, (n) => () => serializeMeeting(n === 1000 ? small : large, {}))).toBe(true);
});
