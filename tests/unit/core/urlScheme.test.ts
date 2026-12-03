import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../src/core/calendar/agenda.ts';
import {
  parseAnotacaiUrl,
  type UrlAction,
  type UrlVerdict,
  urlActionAllowed,
} from '../../../src/core/urlScheme.ts';
import type { CalendarEvent } from '../../../src/shared/types.ts';
import { allDay, event } from './calendar/make.ts';
import { pick, seeded } from './calendar/random.ts';

const ACTIONS: UrlAction[] = ['join-next', 'record-start', 'record-stop', 'record-pause', 'open-today'];

describe('parseAnotacaiUrl', () => {
  test.each(ACTIONS)('each action parses: %s', (action) => {
    expect(parseAnotacaiUrl(`anotacai://${action}`)).toEqual({ action });
    expect(parseAnotacaiUrl(`ANOTACAI://${action}`)).toEqual({ action });
    expect(parseAnotacaiUrl(`aNoTaCaI://${action}`)).toEqual({ action });
    expect(parseAnotacaiUrl(`anotacai://${action}/`)).toEqual({ action });
    expect(parseAnotacaiUrl(`ANOTACAI://${action}/`)).toEqual({ action });
  });

  test.each(
    ACTIONS.flatMap((a) => [
      `anotacai://${a}/?`,
      `anotacai://${a}/#`,
      `anotacai://${a}/ `,
      `anotacai://${a}/\n`,
      `anotacai:///${a}/`,
      `anotacai://${a}%2f`,
      `/anotacai://${a}`,
      `anotacai://${a}/x`,
      `anotacai://${a}//`,
      `anotacai://${a}/..`,
      `anotacai://${a}\\`,
      `anotacai://${a}?`,
      `anotacai://${a}?x=1`,
      `anotacai://${a}#`,
      `anotacai://${a}#x`,
      `anotacai://${a}:80`,
      `anotacai://${a}:`,
      `anotacai://user@${a}`,
      `anotacai://user:secret@${a}`,
      `anotacai://@${a}`,
      `anotacai://${a}.`,
      `anotacai://x.${a}`,
      `anotacai://${a}s`,
      `anotacai://${a.toUpperCase()}`,
      `anotacai://${a.replace('-', '')}`,
      `anotacai://${a.replace('-', '‐')}`,
      `anotacai://${a.replace('-', '%2d')}`,
      `anotacai://${a}\n`,
      `anotacai://${a}\r\n`,
      `anotacai://${a}\0`,
      `anotacai://${a} `,
      ` anotacai://${a}`,
      `\nanotacai://${a}`,
      `anotacai://${a}​`,
      `anotacai://\t${a}`,
      `anotacai:${a}`,
      `anotacai:/${a}`,
      `anotacai:///${a}`,
      `anotacai:\\\\${a}`,
      `anotacai://open/${a}`,
      `anotacai://${a}anotacai://${a}`,
      `https://${a}`,
      `anotacais://${a}`,
      `xanotacai://${a}`,
      `anotacaİ://${a}`, // a dotted capital I, which lowers to i and a combining dot
      `anotacaı://${a}`, // a dotless i
      `ａnotacai://${a}`, // a fullwidth a
      `anotaçaí://${a}`, // the name as people read it
      `"anotacai://${a}"`,
      `--x anotacai://${a}`,
      a,
    ]),
  )('unknown host or extra path is rejected: %j', (url) => {
    expect(parseAnotacaiUrl(url)).toBeUndefined();
  });

  test.each([
    '',
    'anotacai:',
    'anotacai://',
    'anotacai://toString',
    'anotacai://__proto__',
    'anotacai://constructor',
  ])('rejects %j', (url) => {
    expect(parseAnotacaiUrl(url)).toBeUndefined();
  });

  test.each([
    undefined,
    null,
    1,
    {},
    [],
    ['anotacai://join-next'],
    { toString: () => 'anotacai://join-next' },
  ])('what is not a string is rejected and never throws: %j', (value) => {
    expect(parseAnotacaiUrl(value as unknown as string)).toBeUndefined();
  });

  test('a very long one is rejected', () => {
    expect(parseAnotacaiUrl(`anotacai://${'join-next'.repeat(200_000)}`)).toBeUndefined();
  });

  test('property: whatever is added, taken away or swapped, only the exact form parses', () => {
    const extra = ['/', '?', '#', '@', ':', '.', ' ', '\n', '\0', '%', 'a', '-', '\\', '‮', '\ud800'];
    for (let seed = 1; seed <= 5000; seed++) {
      const random = seeded(seed);
      const action = pick(random, ACTIONS);
      const url = `anotacai://${action}`;
      const i = Math.floor(random() * (url.length + 1));
      const added = url.slice(0, i) + pick(random, extra) + url.slice(i);
      const cut = url.slice(0, i) + url.slice(i + 1);
      const wanted = added === `${url}/` ? { action } : undefined;
      expect(parseAnotacaiUrl(added), JSON.stringify(added)).toEqual(wanted);
      if (cut !== url) expect(parseAnotacaiUrl(cut), JSON.stringify(cut)).toBeUndefined();
    }
  });
});

describe('urlActionAllowed', () => {
  const now = new Date('2026-11-24T14:50:00Z');
  const meeting = (over: Partial<CalendarEvent> = {}) =>
    event('M', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', {
      joinUrl: 'https://example.zoom.us/j/123456789',
      ...over,
    });
  const agendaOf = (...events: CalendarEvent[]) => buildAgenda(events, now, 'UTC', false);
  const verdict = (action: UrlAction, recordDecision: unknown, agenda = agendaOf(meeting())): UrlVerdict =>
    urlActionAllowed(action, { recordDecision: recordDecision as 'ask', agenda, now });

  test('a URL can never start a recording covered by a never-record rule', () => {
    expect(verdict('record-start', 'never')).toBe('refuse');
  });

  test.each(['ask', 'auto', 'adhoc'])('record-start with %s asks for a click', (recordDecision) => {
    expect(verdict('record-start', recordDecision)).toBe('confirm');
    expect(verdict('record-start', recordDecision, agendaOf())).toBe('confirm');
  });

  test.each([undefined, null, '', 'NEVER', 'toString', true])(
    'an unknown decision is refused: %j',
    (value) => {
      expect(verdict('record-start', value)).toBe('refuse');
    },
  );

  test('nothing but record-start asks, and record-start is never simply allowed', () => {
    for (const action of ACTIONS) {
      for (const decision of ['never', 'ask', 'auto', 'adhoc']) {
        const seen = verdict(action, decision);
        if (action === 'record-start') expect(seen).not.toBe('allow');
        else expect(seen).toBe('allow');
      }
    }
  });

  test.each(['record-stop', 'record-pause', 'open-today'] as const)('%s needs no meeting', (action) => {
    expect(verdict(action, 'never', agendaOf())).toBe('allow');
  });

  test.each<[string, CalendarEvent[], UrlVerdict]>([
    ['a meeting near', [meeting()], 'allow'],
    ['none', [], 'refuse'],
    ['one without a link', [meeting({ joinUrl: undefined })], 'refuse'],
    ['a link that may not be opened', [meeting({ joinUrl: 'file:///etc/hosts' })], 'refuse'],
    ['a link with user info', [meeting({ joinUrl: 'https://a@example.com/x' })], 'refuse'],
    ['one that is too far', [meeting({ start: '2026-11-24T15:05:01Z' })], 'refuse'],
    [
      'an all-day one',
      [{ ...allDay('D', '2026-11-24', '2026-11-25'), joinUrl: 'https://example.com/x' }],
      'refuse',
    ],
  ])('join-next with %s', (_, events, expected) => {
    expect(verdict('join-next', 'ask', agendaOf(...events))).toBe(expected);
  });

  test('an action that does not exist is refused', () => {
    expect(verdict('wipe' as UrlAction, 'ask')).toBe('refuse');
    expect(verdict('toString' as UrlAction, 'ask')).toBe('refuse');
  });
});
