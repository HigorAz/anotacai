import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../src/core/calendar/agenda.ts';
import { joinAddress } from '../../../src/core/calendar/menu.ts';
import { createReminderDesk } from '../../../src/core/display/reminderDesk.ts';
import { NO_RECORDING, type RecordingControl } from '../../../src/core/recordingControl.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import { createWindowActions } from '../../../src/core/windowActions.ts';
import type { CalendarEvent } from '../../../src/shared/types.ts';
import { event } from './calendar/make.ts';

const ZOOM = 'https://zoom.us/j/123';
const iso = (time: string) => `2026-11-24T${time}:00-03:00`;
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
  event(title, iso(start), iso(end), over);
const standup = at('Standup', '15:00', '15:30', { joinUrl: ZOOM, platform: 'zoom' });
const linkless = at('Talk', '15:00', '15:30');
const odd = at('Odd', '15:00', '15:30', { joinUrl: 'file:///etc/passwd' });

/** A recording port that does what it is told, and remembers what it was asked. */
function fakeRecording(available: boolean, answer: { ok: boolean; code?: string } = { ok: true }) {
  const asked: (string | undefined)[] = [];
  const control: RecordingControl = {
    available: () => available,
    start: async (eventId) => {
      asked.push(eventId);
      return answer;
    },
  };
  return { control, asked };
}

function setUp(recording: RecordingControl, time = '14:59', events = [standup, linkless, odd]) {
  const now = new Date(iso(time));
  const agenda = buildAgenda(events, now, 'America/Sao_Paulo', false);
  const opened: string[] = [];
  const desk = createReminderDesk({
    leadSec: () => 60,
    teamsDesktop: () => false,
    decide: (e) => matchRules(e, []),
    canRecord: () => recording.available(),
  });
  const actions = createWindowActions({
    now: () => now,
    agenda: () => agenda,
    joinAddress: (id) => joinAddress(agenda, id),
    open: (url) => opened.push(url),
    recording,
    desk,
  });
  return { actions, opened, desk, agenda, now };
}

describe('joining', () => {
  test('a row opens the link of its meeting', () => {
    const { actions, opened } = setUp(NO_RECORDING);
    expect(actions.join(standup.id)).toBe(true);
    expect(opened).toEqual([ZOOM]);
  });

  test('nothing opens for a meeting without a link that may be opened, or one that is not there', () => {
    const { actions, opened } = setUp(NO_RECORDING);
    expect(actions.join(linkless.id)).toBe(false);
    expect(actions.join(odd.id)).toBe(false);
    expect(actions.join('gone')).toBe(false);
    expect(opened).toEqual([]);
  });

  test('the join hotkey opens the next meeting, and nothing when none is near', () => {
    const near = setUp(NO_RECORDING);
    near.actions.hotkey('join-next');
    expect(near.opened).toEqual([ZOOM]);
    const far = setUp(NO_RECORDING, '10:00');
    far.actions.hotkey('join-next');
    expect(far.opened).toEqual([]);
  });
});

describe('recording, without it', () => {
  test('Rec is refused, and the port is never asked to start', async () => {
    const { control, asked } = fakeRecording(false);
    const { actions } = setUp(control);
    expect(await actions.record(standup.id)).toEqual({ ok: false, code: 'unavailable' });
    expect(await actions.record()).toEqual({ ok: false, code: 'unavailable' });
    actions.hotkey('record');
    expect(asked).toEqual([]);
  });

  test('the port that ships has none', async () => {
    expect(NO_RECORDING.available()).toBe(false);
    expect(await NO_RECORDING.start('e')).toEqual({ ok: false, code: 'unavailable' });
  });
});

describe('recording, with it', () => {
  test('Rec starts the recording of its meeting, or of no meeting', async () => {
    const { control, asked } = fakeRecording(true);
    const { actions } = setUp(control);
    expect(await actions.record(standup.id)).toEqual({ ok: true });
    expect(await actions.record()).toEqual({ ok: true });
    expect(asked).toEqual([standup.id, undefined]);
  });

  test('what the port says comes back, and a port that throws says failed', async () => {
    const refused = fakeRecording(true, { ok: false, code: 'never-record' });
    expect(await setUp(refused.control).actions.record(standup.id)).toEqual({
      ok: false,
      code: 'never-record',
    });
    const broken: RecordingControl = {
      available: () => true,
      start: async () => {
        throw new Error('a private title');
      },
    };
    expect(await setUp(broken).actions.record()).toEqual({ ok: false, code: 'failed' });
  });

  test('Join and record on the card opens the link and starts that meeting', async () => {
    const { control, asked } = fakeRecording(true);
    const { actions, opened, desk, agenda, now } = setUp(control, '14:59', [standup]);
    desk.tick(agenda, now);
    const key = desk.view(agenda, now)?.rows[0]?.key ?? '';
    expect(await actions.press(key, 'join-and-record')).toBe(true);
    expect(opened).toEqual([ZOOM]);
    expect(asked).toEqual([standup.id]);
    expect(desk.view(agenda, now)).toBeUndefined();
  });

  test('the record hotkey starts a recording of no meeting', () => {
    const { control, asked } = fakeRecording(true);
    setUp(control).actions.hotkey('record');
    expect(asked).toEqual([undefined]);
  });

  test('the record hotkey toggles: it starts when idle and stops a recording that runs', async () => {
    const calls: string[] = [];
    let recording = false;
    const control: RecordingControl = {
      available: () => true,
      start: async (eventId) => {
        calls.push(`start ${String(eventId)}`);
        recording = true;
        return { ok: true };
      },
      toggleRecord: async () => {
        calls.push(recording ? 'stop' : 'start');
        recording = !recording;
        return { ok: true };
      },
    };
    const { actions } = setUp(control);
    actions.hotkey('record');
    actions.hotkey('record');
    await Promise.resolve();
    expect(calls).toEqual(['start', 'stop']);
    setUp({ ...control, available: () => false }).actions.hotkey('record');
    expect(calls).toEqual(['start', 'stop']);
  });

  test('the pause hotkey toggles the pause of the recording, where there is one', () => {
    let toggled = 0;
    const on = {
      available: () => true,
      start: async () => ({ ok: true }),
      togglePause: () => void toggled++,
    };
    setUp(on).actions.hotkey('pause');
    expect(toggled).toBe(1);
    setUp({ ...on, available: () => false }).actions.hotkey('pause');
    expect(toggled).toBe(1);
    setUp(NO_RECORDING).actions.hotkey('pause'); // without one, nothing
  });
});

describe('the card', () => {
  test('Join opens the link the main process holds, not one a window sends', async () => {
    const { actions, opened, desk, agenda, now } = setUp(NO_RECORDING, '14:59', [standup]);
    desk.tick(agenda, now);
    const key = desk.view(agenda, now)?.rows[0]?.key ?? '';
    expect(await actions.press(key, 'join')).toBe(true);
    expect(opened).toEqual([ZOOM]);
  });

  test('a press the card does not have does nothing', async () => {
    const { actions, opened } = setUp(NO_RECORDING, '14:59', [standup]);
    expect(await actions.press('nope', 'join')).toBe(false);
    expect(opened).toEqual([]);
  });
});

test('an address that is not https or msteams is never opened, whatever gave it', () => {
  const opened: string[] = [];
  const actions = createWindowActions({
    now: () => new Date(iso('14:59')),
    agenda: () => ({ current: [], next: [], today: [], tomorrow: [], stale: false }),
    joinAddress: (id) => id,
    open: (url) => opened.push(url),
    recording: NO_RECORDING,
    desk: createReminderDesk({
      leadSec: () => 60,
      teamsDesktop: () => false,
      decide: (e) => matchRules(e, []),
      canRecord: () => false,
    }),
  });
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://example.com/'])
    expect(actions.join(bad)).toBe(false);
  expect(actions.join('https://example.com/')).toBe(true);
  expect(opened).toEqual(['https://example.com/']);
});

describe('the main language chosen where a recording starts', () => {
  test('Rec and Join and record pass the language the window showed, and none when it gave none', async () => {
    const languages: unknown[] = [];
    const control: RecordingControl = {
      available: () => true,
      start: async (_eventId, language) => {
        languages.push(language);
        return { ok: true };
      },
    };
    const { actions, desk, agenda, now } = setUp(control, '14:59', [standup]);
    await actions.record(standup.id, 'en');
    await actions.record(undefined, 'pt');
    await actions.record();
    desk.tick(agenda, now);
    const key = desk.view(agenda, now)?.rows[0]?.key ?? '';
    expect(await actions.press(key, 'join-and-record', 'auto')).toBe(true);
    expect(languages).toEqual(['en', 'pt', undefined, 'auto']);
  });

  test('a row of the card that can be recorded says the language its recording would start with', () => {
    const now = new Date(iso('14:59'));
    const agenda = buildAgenda([standup], now, 'America/Sao_Paulo', false);
    const desk = createReminderDesk({
      leadSec: () => 60,
      teamsDesktop: () => false,
      decide: (e) => matchRules(e, []),
      canRecord: () => true,
      language: (e) => (e.id === standup.id ? 'en' : 'pt'),
    });
    desk.tick(agenda, now);
    expect(desk.view(agenda, now)?.rows[0]?.language).toBe('en');
    const off = createReminderDesk({
      leadSec: () => 60,
      teamsDesktop: () => false,
      decide: (e) => matchRules(e, []),
      canRecord: () => false,
      language: () => 'en',
    });
    off.tick(agenda, now);
    // Without Join and record there is no language to choose.
    expect(off.view(agenda, now)?.rows[0]).not.toHaveProperty('language');
  });
});
