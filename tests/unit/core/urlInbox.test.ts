import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../src/core/calendar/agenda.ts';
import { pickJoinTarget } from '../../../src/core/calendar/join.ts';
import {
  createUrlInbox,
  NOTICE_NEVER,
  NOTICE_NO_JOIN,
  type UrlAction,
  urlEffect,
} from '../../../src/core/urlScheme.ts';
import type { CalendarEvent, RuleDecision } from '../../../src/shared/types.ts';
import { event } from './calendar/make.ts';
import { pick, seeded } from './calendar/random.ts';

const ACTIONS: UrlAction[] = ['join-next', 'record-start', 'record-stop', 'record-pause', 'open-today'];
const now = new Date('2026-11-24T14:50:00Z');
const agendaOf = (...events: CalendarEvent[]) => buildAgenda(events, now, 'UTC', false);
const soon = (id = 'M', over: Partial<CalendarEvent> = {}) => ({
  ...event('M', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', {
    joinUrl: 'https://example.zoom.us/j/123456789',
    ...over,
  }),
  id,
});
const running = (id: string, over: Partial<CalendarEvent> = {}) => ({
  ...event('R', '2026-11-24T14:30:00Z', '2026-11-24T15:30:00Z', over),
  id,
});
const ask = (): RuleDecision['record'] => 'ask';

describe('urlEffect', () => {
  test('record-start never records: it shows Anotaçaí with Rec, for the owner to click', () => {
    expect(urlEffect('record-start', { agenda: agendaOf(), now, decide: ask })).toEqual({
      type: 'show-popover',
    });
    expect(urlEffect('record-start', { agenda: agendaOf(running('a')), now, decide: () => 'auto' })).toEqual({
      type: 'show-popover',
    });
  });

  test('a URL can never start a recording covered by a never-record rule: refused with the notice', () => {
    const agenda = agendaOf(running('a'), running('b'));
    const decide = (e: CalendarEvent) => (e.id === 'b' ? 'never' : 'ask');
    expect(urlEffect('record-start', { agenda, now, decide })).toEqual({
      type: 'notice',
      text: NOTICE_NEVER,
    });
    expect(NOTICE_NEVER).toBe(
      'A never-record rule covers the meeting that is on now, so Anotaçaí will not record it from a link.',
    );
  });

  test('rules that cannot be read refuse, as a never-record rule would', () => {
    const decide = () => {
      throw new Error('bad rules');
    };
    expect(urlEffect('record-start', { agenda: agendaOf(running('a')), now, decide })).toEqual({
      type: 'notice',
      text: NOTICE_NEVER,
    });
  });

  test('join-next joins the meeting pickJoinTarget picks, and tells when there is none', () => {
    expect(urlEffect('join-next', { agenda: agendaOf(soon('x')), now, decide: ask })).toEqual({
      type: 'join',
      eventId: 'x',
    });
    expect(urlEffect('join-next', { agenda: agendaOf(), now, decide: ask })).toEqual({
      type: 'notice',
      text: NOTICE_NO_JOIN,
    });
  });

  test('stop, pause and open-today', () => {
    const ctx = { agenda: agendaOf(), now, decide: ask };
    expect(urlEffect('record-stop', ctx)).toEqual({ type: 'stop' });
    expect(urlEffect('record-pause', ctx)).toEqual({ type: 'pause' });
    expect(urlEffect('open-today', ctx)).toEqual({ type: 'show-popover' });
    expect(urlEffect('toString' as UrlAction, ctx)).toEqual({ type: 'none' });
  });

  test('property: no URL starts a recording, and the only link opened is the join target of that moment', () => {
    const decisions: RuleDecision['record'][] = ['ask', 'auto', 'never'];
    for (let seed = 1; seed <= 2000; seed++) {
      const random = seeded(seed);
      const events = Array.from({ length: Math.floor(random() * 5) }, (_, i) => {
        const startMin = Math.floor(random() * 120) - 60;
        const start = new Date(now.getTime() + startMin * 60_000);
        const end = new Date(start.getTime() + (15 + Math.floor(random() * 60)) * 60_000);
        return {
          ...event(`e${i}`, start.toISOString(), end.toISOString(), {
            ...(random() < 0.7 && { joinUrl: `https://example.zoom.us/j/${100000000 + i}` }),
          }),
          id: `e${i}`,
        };
      });
      const rule = new Map(events.map((e) => [e.id, pick(random, decisions)]));
      const agenda = agendaOf(...events);
      const ctx = { agenda, now, decide: (e: CalendarEvent) => rule.get(e.id) ?? 'ask' };
      for (const action of ACTIONS) {
        const effect = urlEffect(action, ctx);
        expect(['join', 'show-popover', 'stop', 'pause', 'notice']).toContain(effect.type);
        if (effect.type === 'join') {
          expect(action).toBe('join-next');
          expect(effect.eventId).toBe(pickJoinTarget(agenda, now)?.id);
        }
      }
      const start = urlEffect('record-start', ctx);
      const never = agenda.current.some((e) => rule.get(e.id) === 'never');
      expect(start).toEqual(never ? { type: 'notice', text: NOTICE_NEVER } : { type: 'show-popover' });
    }
  });
});

describe('createUrlInbox', () => {
  function setUp() {
    const ran: UrlAction[] = [];
    const said: string[] = [];
    const inbox = createUrlInbox({ run: (a) => ran.push(a), log: (l) => said.push(l) });
    return { inbox, ran, said };
  }

  test('a URL that arrives before the app is ready runs once it is, in order, once per action', () => {
    const { inbox, ran } = setUp();
    inbox.receive('anotacai://open-today', 0);
    inbox.receive('anotacai://record-pause', 1);
    inbox.receive('anotacai://open-today', 2);
    expect(ran).toEqual([]);
    inbox.ready(5000);
    expect(ran).toEqual(['open-today', 'record-pause']);
    inbox.receive('anotacai://record-stop', 5001);
    expect(ran).toEqual(['open-today', 'record-pause', 'record-stop']);
  });

  test('anything else is refused and logged without its text', () => {
    const { inbox, ran, said } = setUp();
    inbox.ready(0);
    for (const bad of ['anotacai://join-next/x', 'https://example.com/secret-title', undefined, 42])
      inbox.receive(bad, 0);
    expect(ran).toEqual([]);
    // One line for the refusals of ten seconds, as for the drops.
    expect(said).toEqual(['url: refused']);
  });

  test('a flood of bad links logs one line in ten seconds, before ready too', () => {
    const { inbox, ran, said } = setUp();
    for (let i = 0; i < 10_000; i++) inbox.receive(`anotacai://x${i}`, i);
    expect(said).toEqual(['url: refused']);
    inbox.receive('anotacai://bad', 10_000);
    expect(said.length).toBe(2);
    inbox.receive('anotacai://bad', 19_999);
    expect(said.length).toBe(2);
    inbox.receive('anotacai://bad', 20_000);
    expect(said.length).toBe(3);
    inbox.ready(20_000);
    inbox.receive('anotacai://open-today', 20_000);
    expect(ran).toEqual(['open-today']);
  });

  test('logs name the action only', () => {
    const { inbox, said } = setUp();
    inbox.ready(0);
    inbox.receive('ANOTACAI://join-next/', 0);
    expect(said).toEqual(['url: join-next']);
  });

  test('a flood of URLs runs each action at most once a second and five times in ten seconds', () => {
    const { inbox, ran, said } = setUp();
    inbox.ready(0);
    for (let i = 0; i < 10_000; i++) inbox.receive(`anotacai://${ACTIONS[i % ACTIONS.length]}`, i % 900);
    expect(ran).toEqual(ACTIONS);
    for (let i = 0; i < 9000; i++) inbox.receive('anotacai://open-today', 1000 + i);
    expect(ran).toEqual(ACTIONS);
    inbox.receive('anotacai://open-today', 10_000);
    expect(ran).toEqual([...ACTIONS, 'open-today']);
    // A line for each that ran, and one for drops in ten seconds.
    expect(said.filter((l) => l === 'url: too many, dropped').length).toBe(1);
    expect(said.length).toBe(ACTIONS.length + 1 + 1);
  });

  test('the same action again within a second is dropped', () => {
    const { inbox, ran } = setUp();
    inbox.ready(0);
    inbox.receive('anotacai://record-pause', 0);
    inbox.receive('anotacai://record-pause', 999);
    inbox.receive('anotacai://record-pause', 1000);
    expect(ran).toEqual(['record-pause', 'record-pause']);
  });

  test('before ready, a flood keeps one of each action', () => {
    const { inbox, ran } = setUp();
    for (let i = 0; i < 10_000; i++) inbox.receive(`anotacai://${ACTIONS[i % ACTIONS.length]}`, 0);
    expect(inbox.pending()).toBe(ACTIONS.length);
    inbox.ready(0);
    expect(inbox.pending()).toBe(0);
    expect(ran).toEqual(ACTIONS);
  });

  test('an action that throws is logged, and the next still runs', () => {
    const said: string[] = [];
    const ran: UrlAction[] = [];
    const inbox = createUrlInbox({
      run(a) {
        if (a === 'open-today') throw new Error('Meeting with Ana Souza');
        ran.push(a);
      },
      log: (l) => said.push(l),
    });
    inbox.ready(0);
    inbox.receive('anotacai://open-today', 0);
    inbox.receive('anotacai://record-stop', 0);
    expect(ran).toEqual(['record-stop']);
    expect(said).toContain('url: open-today failed');
    expect(said.join('\n')).not.toContain('Ana');
  });
});
