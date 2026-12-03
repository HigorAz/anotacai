import { expect, test } from 'vitest';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { allDay, event } from './make.ts';

const at = (title: string, over = {}) =>
  event(title, '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00', over);
const link = { joinUrl: 'https://zoom.us/j/1' };
const events = [
  at('plain', link),
  at('declined', { ...link, myResponse: 'declined' }),
  allDay('holiday', '2026-11-24', '2026-11-25'),
  at('cancelled', { ...link, status: 'cancelled' }),
  at('maybe', { ...link, myResponse: 'tentative' }),
  at('draft', { ...link, status: 'tentative' }),
  at('linkless'),
  at('unanswered', { ...link, myResponse: 'unknown', calendarId: 'home' }),
];
const titles = (f: Partial<typeof DEFAULT_FILTERS>) =>
  applyFilters(events, { ...DEFAULT_FILTERS, ...f }).map((e) => e.title);

test('hides declined, all-day and cancelled by default', () => {
  expect(titles({})).toEqual(['plain', 'maybe', 'draft', 'linkless', 'unanswered']);
});

test('each default can be turned off', () => {
  expect(titles({ hideDeclined: false })).toContain('declined');
  expect(titles({ hideAllDay: false })).toContain('holiday');
  expect(titles({ hideCancelled: false })).toContain('cancelled');
});

test('tentative and linkless hidden only when set', () => {
  expect(titles({ hideTentative: true })).toEqual(['plain', 'linkless', 'unanswered']);
  expect(titles({ hideLinkless: true })).toEqual(['plain', 'maybe', 'draft', 'unanswered']);
});

test('calendarIds keeps the named calendars, and an empty list keeps none', () => {
  expect(titles({ calendarIds: ['home'] })).toEqual(['unanswered']);
  expect(titles({ calendarIds: [] })).toEqual([]);
});
