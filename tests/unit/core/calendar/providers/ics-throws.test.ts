import { expect, test, vi } from 'vitest';
import { day, event, feed, ids, provider } from './feeds.ts';

// What reads an event may fail in a way nobody thought of, such as on a text that is too long for a pattern.
const calls = vi.hoisted(() => ({ texts: 0 }));
vi.mock('../../../../../src/core/calendar/event.ts', async (original) => {
  const real = await original<typeof import('../../../../../src/core/calendar/event.ts')>();
  const normalizeIcsEvent: typeof real.normalizeIcsEvent = (raw, calendarId) => {
    if (raw.title !== 'Odd' && !raw.start.startsWith('2026-11-24T02'))
      return real.normalizeIcsEvent(raw, calendarId);
    if (raw.title === 'Odd') calls.texts++;
    throw new RangeError('too long: the text');
  };
  return { ...real, normalizeIcsEvent };
});
vi.mock('../../../../../src/core/calendar/zone.ts', async (original) => {
  const real = await original<typeof import('../../../../../src/core/calendar/zone.ts')>();
  const isDate = (text: string) => {
    if (text === '2026-11-13') throw new RangeError('not a date: the text');
    return real.isDate(text);
  };
  return { ...real, isDate };
});

test('any failure of one event is counted, and the others stay', async () => {
  const { ics } = provider([
    feed(
      event('UID:a', 'DTSTART:20261124T100000Z'),
      event('UID:odd', 'DTSTART:20261124T000000Z', 'RRULE:FREQ=HOURLY;COUNT=20', 'SUMMARY:Odd'),
      event('UID:odd2', 'DTSTART:20261124T000000Z', 'EXDATE:20261113T100000Z'),
      event('UID:b', 'DTSTART:20261124T110000Z'),
      event('UID:c', 'DTSTART:20261124T010000Z', 'RRULE:FREQ=HOURLY;COUNT=3'),
    ),
  ]);
  expect(ids(await ics.listEvents(...day('2026-11-24')))).toEqual([
    'c:2026-11-24T01:00:00Z', // and not the one after it
    'c:2026-11-24T03:00:00Z',
    'a:2026-11-24T10:00:00Z',
    'b:2026-11-24T11:00:00Z',
  ]);
  expect(await ics.status()).toMatchObject({
    state: 'ok',
    detail: 'feed 1 (cal1.example.com): 3 events could not be read',
  });
  expect(calls.texts).toBe(1); // not again for each occurrence
});
