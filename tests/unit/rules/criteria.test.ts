import { describe, expect, test } from 'vitest';
import { eventOfMeeting } from '../../../src/core/claude/digestRunner.ts';
import { previewRule } from '../../../src/core/rules/edit.ts';
import { type FullRule, matchRules, ruleProblem } from '../../../src/core/rules/rules.ts';
import type { CalendarEvent, MeetingFront } from '../../../src/shared/types.ts';

// Goal 4 (full-screen alert for starred meetings and meetings with a link) and goal 9 (a never-record switch
// for one meeting or its series): the match fields eventId, seriesId, starred and hasLink.

const event = (over: Partial<CalendarEvent> & { starred?: true } = {}): CalendarEvent => ({
  id: 'uid-1:2026-11-24T18:00:00Z',
  providerId: 'graph',
  calendarId: 'work',
  seriesId: 'uid-1',
  title: 'Planejamento',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T16:00:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
  attendeesKnown: true,
  ...over,
});
const rule = (effect: FullRule['effect'], match: FullRule['match']): FullRule => ({ id: 'r', effect, match });

describe('one meeting or its series', () => {
  test('a never-record rule by event id matches that occurrence only', () => {
    const never = rule('never-record', { eventId: 'uid-1:2026-11-24T18:00:00Z' });
    expect(matchRules(event(), [never]).record).toBe('never');
    expect(matchRules(event({ id: 'uid-1:2026-12-01T18:00:00Z' }), [never]).record).toBe('ask');
    expect(matchRules(event(), [never]).uncheckedRules).toEqual([]);
  });

  test('a never-record rule by series id matches every occurrence of the series, and nothing else', () => {
    const never = rule('never-record', { seriesId: 'uid-1' });
    expect(matchRules(event({ id: 'uid-1:2026-12-01T18:00:00Z' }), [never]).record).toBe('never');
    expect(matchRules(event({ seriesId: 'uid-2' }), [never]).record).toBe('ask');
    const single = event();
    delete single.seriesId;
    expect(matchRules(single, [never]).record).toBe('ask');
    expect(matchRules(single, [never]).uncheckedRules).toEqual([]);
  });

  test('a merged meeting is that meeting in any of its copies', () => {
    const never = rule('never-record', { eventId: 'other-provider-id' });
    const copy = { ...event(), id: 'other-provider-id', providerId: 'eventkit' as const };
    expect(matchRules(event({ copies: [copy] }), [never]).record).toBe('never');
  });

  test('the meeting file of that meeting is that meeting too; an ad hoc one never is', () => {
    const file: MeetingFront = {
      id: '20261124-150000-a1b2c3',
      title: 'Planejamento',
      start: '2026-11-24T15:00:00-03:00',
      source: 'calendar',
      attendees: [],
      languages: [],
      speakers: [],
      summary: 'pending',
      calendar_event_id: 'uid-1:2026-11-24T18:00:00Z',
      series_id: 'uid-1',
    };
    const byEvent = rule('never-record', { eventId: 'uid-1:2026-11-24T18:00:00Z' });
    const bySeries = rule('never-record', { seriesId: 'uid-1' });
    expect(matchRules(eventOfMeeting(file), [byEvent]).record).toBe('never');
    expect(matchRules(eventOfMeeting(file), [bySeries]).record).toBe('never');
    const adhoc: MeetingFront = { ...file, source: 'adhoc' };
    delete adhoc.calendar_event_id;
    delete adhoc.series_id;
    expect(matchRules(eventOfMeeting(adhoc), [byEvent, bySeries]).record).toBe('ask');
  });
});

describe('starred and has a link', () => {
  test('a full-screen alert for starred meetings: the event says it is starred (high importance)', () => {
    const alert = rule('full-screen-alert', { starred: true });
    expect(matchRules(event({ starred: true }), [alert]).alert).toBe('full-screen');
    expect(matchRules(event(), [alert]).alert).toBe('card');
    expect(matchRules(event(), [alert]).uncheckedRules).toEqual([]);
  });

  test('a full-screen alert for meetings with a link', () => {
    const alert = rule('full-screen-alert', { hasLink: true });
    expect(matchRules(event({ joinUrl: 'https://zoom.us/j/1', platform: 'zoom' }), [alert]).alert).toBe(
      'full-screen',
    );
    expect(matchRules(event(), [alert]).alert).toBe('card');
  });

  test('criteria combine with the others: every field must match', () => {
    const alert = rule('full-screen-alert', { hasLink: true, titlePattern: 'plan*' });
    const linked = { joinUrl: 'https://zoom.us/j/1' };
    expect(matchRules(event(linked), [alert]).alert).toBe('full-screen');
    expect(matchRules(event({ ...linked, title: 'Other' }), [alert]).alert).toBe('card');
  });

  test('a meeting file has a link when its frontmatter has one', () => {
    const file: MeetingFront = {
      id: 'x',
      title: 't',
      start: '2026-11-24T15:00:00-03:00',
      source: 'adhoc',
      attendees: [],
      languages: [],
      speakers: [],
      summary: 'pending',
    };
    const block = rule('block-summary', { hasLink: true });
    expect(matchRules(eventOfMeeting(file), [block]).summary).toBe('ask');
    expect(
      matchRules(eventOfMeeting({ ...file, join_url: 'https://meet.example.com/a' }), [block]).summary,
    ).toBe('block');
  });

  test('a meeting file is starred when the facts kept of its event say so', () => {
    const file: MeetingFront = {
      id: 'x',
      title: 't',
      start: '2026-11-24T15:00:00-03:00',
      source: 'calendar',
      attendees: [],
      languages: [],
      speakers: [],
      summary: 'pending',
    };
    const block = rule('block-summary', { starred: true });
    expect(matchRules(eventOfMeeting(file, { starred: true }), [block]).summary).toBe('block');
    expect(matchRules(eventOfMeeting(file, {}), [block]).summary).toBe('ask');
  });

  test('the preview shows what such a rule matches', () => {
    const today = [event({ starred: true, title: 'Board' }), event({ id: 'b', title: 'Lunch' })];
    expect(
      previewRule(rule('full-screen-alert', { starred: true }), today).matches.map((m) => m.title),
    ).toEqual(['Board']);
  });
});

describe('what a rule may hold', () => {
  test('starred and hasLink are true or absent; event and series ids are text', () => {
    expect(ruleProblem(rule('full-screen-alert', { starred: true }))).toBeUndefined();
    expect(ruleProblem(rule('full-screen-alert', { hasLink: true }))).toBeUndefined();
    expect(ruleProblem(rule('never-record', { eventId: 'e', seriesId: 's' }))).toBeUndefined();
    expect(ruleProblem({ id: 'r', effect: 'full-screen-alert', match: { starred: false } })).toBe(
      'The field starred is not true.',
    );
    expect(ruleProblem({ id: 'r', effect: 'full-screen-alert', match: { hasLink: 'yes' } })).toBe(
      'The field hasLink is not true.',
    );
    expect(ruleProblem({ id: 'r', effect: 'never-record', match: { eventId: 7 } })).toBe(
      'The field eventId is not text.',
    );
    expect(ruleProblem({ id: 'r', effect: 'never-record', match: { seriesId: '  ' } })).toBe(
      'The series is empty.',
    );
    expect(ruleProblem({ id: 'r', effect: 'never-record', match: { eventId: '' } })).toBe(
      'The meeting is empty.',
    );
  });
});
