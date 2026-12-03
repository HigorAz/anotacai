import { expect, test, vi } from 'vitest';
import { event, feed, list } from './feeds.ts';

// Where the rules of a zone are read from: node-ical walks from there.
const given = vi.hoisted(() => ({ starts: [] as string[] }));
vi.mock('../../../../../src/core/calendar/providers/nodeIcal.ts', async (original) => {
  const real = await original<typeof import('../../../../../src/core/calendar/providers/nodeIcal.ts')>();
  const parseOne: typeof real.parseOne = (lines, uid) => {
    const start = lines.find((l) => l.startsWith('DTSTART:'));
    if (uid === 'zone' && start && lines.some((l) => l.includes('YEARLY')))
      given.starts.push(start.slice(8, 16));
    return real.parseOne(lines, uid);
  };
  return { ...real, parseOne };
});

test.each([
  ['16010101', 'BYMONTH=10;BYDAY=-1SU', '19700101'],
  ['19990501', 'BYMONTH=10;BYDAY=-1SU', '19990501'],
  ['19300501', 'BYMONTH=10;BYDAY=-1SU;COUNT=5', '19300501'],
  ['16010501', 'BYMONTH=10;BYDAY=-1SU;COUNT=7420', '19000501'],
  ['19300501', 'BYMONTH=10;BYDAY=-1SU;COUNT=7421', '19700501'],
  ['19300501', 'BYMONTH=10;BYDAY=-1SU;COUNT=999999', '19700501'],
  ['19300501', 'BYMONTH=10;BYDAY=-1SU;UNTIL=19701231T000000Z', '19300501'],
  ['19300501', 'BYMONTH=10;BYDAY=-1SU;UNTIL=19710101T000000Z', '19700501'],
  ['16040229', 'COUNT=9', '19040229'],
  ['16040229', 'INTERVAL=1', '19720229'],
])('a rule of %s with %s is read from %s', async (start, rule, from) => {
  given.starts.length = 0;
  const zone = [
    'BEGIN:VTIMEZONE',
    'TZID:Office',
    'BEGIN:STANDARD',
    `DTSTART:${start}T020000`,
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0300',
    `RRULE:FREQ=YEARLY;${rule}`,
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  await list(feed(zone, event('DTSTART;TZID=Office:20261124T100000')), '2026-11-24', 1);
  expect(given.starts).toEqual([from]);
});
