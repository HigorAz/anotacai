import { expect, test } from 'vitest';
import { AGENDA_FILE, MAX_AGENDA_EVENTS, parseAgenda } from '../../../../src/core/claude/agendaFile.ts';

const EVENT = {
  id: 'uid-1:2026-11-24T18:00:00Z',
  title: 'Client Cadence',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  isAllDay: false,
};
const FILE = {
  version: 1,
  writtenAt: '2026-11-24T17:00:00Z',
  until: '2026-12-08T00:00:00Z',
  events: [EVENT],
};
const parse = (over: object = {}) => parseAgenda(JSON.stringify({ ...FILE, ...over }));

test('the name of the file in the data folder of the app', () => {
  expect(AGENDA_FILE).toBe('agenda.json');
});

test('an agenda is read, and what is not known is left out', () => {
  expect(parse()).toEqual(FILE);
  expect(parseAgenda(`\ufeff${JSON.stringify(FILE)}`)).toEqual(FILE);
  expect(
    parse({
      extra: 1,
      events: [
        {
          ...EVENT,
          bodyText: 'x',
          joinUrl: 'y',
          location: 'Room',
          organizer: { name: 'Ana Souza', phone: '1' },
          platform: 'teams',
        },
      ],
    }),
  ).toEqual({
    ...FILE,
    events: [{ ...EVENT, location: 'Room', organizer: { name: 'Ana Souza' }, platform: 'teams' }],
  });
});

test.each(['', '{', 'null', '[]', '"x"', '5'])('what is not an agenda is refused: %j', (text) => {
  expect(parseAgenda(text)).toBeUndefined();
});

test.each([
  { version: 2 },
  { version: '1' },
  { writtenAt: 'now' },
  { writtenAt: `2026-11-24T17:00:00.${'1'.repeat(100_000)}Z` },
  { writtenAt: '2026-02-30T10:00:00Z' },
  { until: undefined },
  { until: '2026-12-08' },
  { events: {} },
  { events: undefined },
  { events: [null] },
  { events: [{ ...EVENT, id: '' }] },
  { events: [{ ...EVENT, id: undefined }] },
  { events: [{ ...EVENT, title: 5 }] },
  { events: [{ ...EVENT, start: 'soon' }] },
  { events: [{ ...EVENT, end: '2026-11-24T10:00:00' }] },
  { events: [{ ...EVENT, isAllDay: 'no' }] },
  { events: [{ ...EVENT, platform: 'other-thing' }] },
  { events: [{ ...EVENT, organizer: 'Ana' }] },
  { events: Array.from({ length: MAX_AGENDA_EVENTS + 1 }, () => EVENT) },
])('an agenda with %j is refused', (over) => {
  expect(parse(over)).toBeUndefined();
});

test('the most events there can be', () => {
  expect(parse({ events: Array.from({ length: MAX_AGENDA_EVENTS }, () => EVENT) })?.events).toHaveLength(
    1000,
  );
});
