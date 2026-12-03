import { describe, expect, test } from 'vitest';
import {
  normalizeGraphEvent,
  normalizeIcsEvent,
  type RawGraphEvent,
} from '../../../../src/core/calendar/event.ts';
import { mergeEvents } from '../../../../src/core/calendar/merge.ts';
import { packAnswer, unpackAnswer } from '../../../../src/core/calendar/providers/icsAnswer.ts';
import { readFeed } from '../../../../src/core/calendar/providers/icsEvents.ts';
import { Work } from '../../../../src/core/calendar/providers/icsLimits.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { day, event, feed } from './providers/feeds.ts';

// Goal 4 names "starred" meetings. Outlook has no star on an event: the routes give importance instead, which is
// what "starred" is read as. Graph: importance high. ICS: PRIORITY 1 to 4 (RFC 5545 high), or Outlook's
// X-MICROSOFT-CDO-IMPORTANCE 2. EventKit gives none, so a meeting read only from the Mac's calendar is never
// starred.

const graph = (importance?: string): RawGraphEvent => ({
  id: 'AAMk1',
  iCalUId: 'U1',
  type: 'singleInstance',
  subject: 'Planning',
  start: { dateTime: '2026-11-24T18:00:00.0000000', timeZone: 'UTC' },
  end: { dateTime: '2026-11-24T18:30:00.0000000', timeZone: 'UTC' },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  attendees: [],
  ...(importance !== undefined && { importance }),
});

describe('Graph', () => {
  test('importance high is starred; normal, low and none are not', () => {
    expect(normalizeGraphEvent(graph('high')).starred).toBe(true);
    for (const i of ['normal', 'low', undefined, 'HIGH!'])
      expect(normalizeGraphEvent(graph(i))).not.toHaveProperty('starred');
  });
});

describe('ICS', () => {
  const [from, to] = day('2026-11-24');
  const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC' };
  const one = async (...lines: string[]) => {
    const read = await readFeed(feed(event('DTSTART:20261124T130000Z', ...lines)), {
      ...options,
      work: new Work(() => 0),
    });
    // Through the worker's answer, as the app reads a feed.
    return unpackAnswer(packAnswer(read)).events[0];
  };

  test('PRIORITY 1 to 4 is starred, 5 to 9 and 0 are not', async () => {
    for (const p of ['1', '4']) expect((await one(`PRIORITY:${p}`))?.starred).toBe(true);
    for (const p of ['0', '5', '9', 'x']) expect(await one(`PRIORITY:${p}`)).not.toHaveProperty('starred');
    expect(await one()).not.toHaveProperty('starred');
  });

  test("Outlook's importance 2 is starred", async () => {
    expect((await one('X-MICROSOFT-CDO-IMPORTANCE:2'))?.starred).toBe(true);
    expect(await one('X-MICROSOFT-CDO-IMPORTANCE:1')).not.toHaveProperty('starred');
  });

  test('the normalizer takes either', () => {
    const raw = { uid: 'u', start: '2026-11-24T13:00:00Z', end: '2026-11-24T14:00:00Z' };
    expect(normalizeIcsEvent({ ...raw, priority: '2' }, 'c').starred).toBe(true);
    expect(normalizeIcsEvent({ ...raw, importance: '2' }, 'c').starred).toBe(true);
    expect(normalizeIcsEvent(raw, 'c')).not.toHaveProperty('starred');
  });
});

test('a merged meeting is starred when any of its copies is', () => {
  const kept = { ...normalizeGraphEvent(graph()) } as CalendarEvent;
  const other = { ...kept, providerId: 'ics', calendarId: 'ics', starred: true } as CalendarEvent;
  const [merged] = mergeEvents([[kept], [other]]);
  expect((merged as CalendarEvent & { starred?: true }).starred).toBe(true);
  const [plain] = mergeEvents([[kept], [{ ...other, starred: undefined } as CalendarEvent]]);
  expect(plain).not.toHaveProperty('starred');
});
