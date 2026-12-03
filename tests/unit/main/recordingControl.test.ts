import { describe, expect, test } from 'vitest';
import type { StartRequest, StartResult } from '../../../src/core/recording/service.ts';
import { ADHOC_TITLE, createRecordingControl } from '../../../src/main/services/recordingControl.ts';
import type { CalendarEvent } from '../../../src/shared/types.ts';

const event = {
  id: 'uid-1:2026-11-24T18:00:00Z',
  providerId: 'ics',
  calendarId: 'c',
  title: 'Planejamento de Integração',
  start: '2026-11-24T18:00:00Z',
  end: '2026-11-24T18:30:00Z',
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  attendees: [],
  attendeesKnown: true,
} as unknown as CalendarEvent;

function setup(
  result: StartResult | Error = { ok: true, sessionId: 's1' },
  supported = true,
  language?: (event: CalendarEvent | undefined) => 'pt' | 'en' | 'auto',
) {
  const asked: StartRequest[] = [];
  const calls: string[] = [];
  const control = createRecordingControl({
    ...(language && { language }),
    supported: () => supported,
    events: () => [event],
    service: {
      async start(request) {
        asked.push(request);
        if (result instanceof Error) throw result;
        return result;
      },
      stop: () => calls.push('stop') > 0,
      pause: () => calls.push('pause') > 0,
      resume: () => {
        calls.push('resume');
        return { ok: true };
      },
      shown: () => ({ state: 'idle' }),
    },
  });
  return { control, asked, calls };
}

describe('RecordingControl', () => {
  test('is available where capture is', () => {
    expect(setup().control.available()).toBe(true);
    expect(setup(undefined, false).control.available()).toBe(false);
  });

  test('a meeting of the calendar is recorded as that meeting', async () => {
    const { control, asked } = setup();
    expect(await control.start(event.id)).toEqual({ ok: true });
    expect(asked).toEqual([
      { title: event.title, source: 'calendar', eventId: event.id, scheduledEnd: event.end, event },
    ]);
  });

  test('without a meeting it is ad hoc', async () => {
    const { control, asked } = setup();
    expect(await control.start()).toEqual({ ok: true });
    expect(asked).toEqual([{ title: ADHOC_TITLE, source: 'adhoc' }]);
  });

  test('a meeting that is not known any more is refused and nothing starts', async () => {
    const { control, asked } = setup();
    expect(await control.start('gone')).toEqual({ ok: false, code: 'unknown-event' });
    expect(asked).toEqual([]);
  });

  test('a refusal comes back as its code', async () => {
    const { control } = setup({ ok: false, reason: 'never-record' });
    expect(await control.start(event.id)).toEqual({ ok: false, code: 'never-record' });
  });

  test('an error is a code, never its words', async () => {
    const { control } = setup(new Error('/Users/someone/secret path'));
    expect(await control.start()).toEqual({ ok: false, code: 'failed' });
  });

  test('where capture is not, nothing starts', async () => {
    const { control, asked } = setup(undefined, false);
    expect(await control.start()).toEqual({ ok: false, code: 'unavailable' });
    expect(asked).toEqual([]);
  });

  test('the pause hotkey pauses a recording and resumes a paused one, and does nothing otherwise', () => {
    const calls: string[] = [];
    let state: 'idle' | 'recording' | 'paused' = 'recording';
    const control = createRecordingControl({
      supported: () => true,
      events: () => [],
      service: {
        start: async () => ({ ok: true, sessionId: 's1' }),
        stop: () => true,
        pause: () => calls.push('pause') > 0,
        resume: () => {
          calls.push('resume');
          return { ok: true };
        },
        shown: () => ({ state }),
      },
    });
    control.togglePause();
    state = 'paused';
    control.togglePause();
    state = 'idle';
    control.togglePause();
    expect(calls).toEqual(['pause', 'resume']);
  });

  test('the record hotkey starts a recording of no meeting when idle, and stops one that records or is paused', async () => {
    const calls: string[] = [];
    let state: 'idle' | 'recording' | 'paused' | 'stopping' = 'idle';
    const control = createRecordingControl({
      supported: () => true,
      events: () => [],
      service: {
        start: async (request) => {
          calls.push(`start ${request.source}`);
          return { ok: true, sessionId: 's1' };
        },
        stop: () => calls.push('stop') > 0,
        pause: () => calls.push('pause') > 0,
        resume: () => ({ ok: true }),
        shown: () => ({ state }),
      },
    });
    expect(await control.toggleRecord()).toEqual({ ok: true });
    state = 'recording';
    expect(await control.toggleRecord()).toEqual({ ok: true });
    state = 'paused';
    expect(await control.toggleRecord()).toEqual({ ok: true });
    state = 'stopping'; // a stop that is being finished is not a start
    expect(await control.toggleRecord()).toEqual({ ok: false, code: 'stopping' });
    expect(calls).toEqual(['start adhoc', 'stop', 'stop']);
  });

  test('stop, pause and resume go to the service', () => {
    const { control, calls } = setup();
    expect(control.stop()).toBe(true);
    expect(control.pause()).toBe(true);
    expect(control.resume()).toEqual({ ok: true });
    expect(calls).toEqual(['stop', 'pause', 'resume']);
  });
});

describe("the video key: a video's sound, without the microphone", () => {
  function video(front?: () => Promise<{ title: string; link?: string; app?: string }>) {
    let shown: { state: 'idle' | 'recording' | 'paused' | 'stopping'; sessionId?: string } = {
      state: 'idle',
    };
    const asked: StartRequest[] = [];
    const calls: string[] = [];
    let next = 0;
    const control = createRecordingControl({
      supported: () => true,
      events: () => [],
      service: {
        start: async (request) => {
          asked.push(request);
          return { ok: true, sessionId: `v${++next}` };
        },
        stop: () => calls.push('stop') > 0,
        pause: () => calls.push('pause') > 0,
        resume: () => ({ ok: true }),
        shown: () => shown,
      },
      ...(front && { front }),
    });
    return { control, asked, calls, show: (s: typeof shown) => (shown = s) };
  }

  test('starts the system audio alone, named after the window in front, with its page and app', async () => {
    const v = video(async () => ({
      title: 'Keynote - YouTube',
      link: 'https://www.example.com/w',
      app: 'Google Chrome',
    }));
    expect(await v.control.toggleVideo()).toEqual({ ok: true });
    expect(v.asked).toEqual([
      {
        title: 'Keynote - YouTube',
        link: 'https://www.example.com/w',
        app: 'Google Chrome',
        source: 'adhoc',
        channels: ['others'],
      },
    ]);
  });

  test('stops the recording it started, and leaves any other one alone', async () => {
    const v = video();
    await v.control.toggleVideo();
    expect(v.asked[0]).toMatchObject({ title: 'Video', channels: ['others'] });
    v.show({ state: 'recording', sessionId: 'v1' });
    expect(await v.control.toggleVideo()).toEqual({ ok: true });
    expect(v.calls).toEqual(['stop']);
    v.show({ state: 'recording', sessionId: 'meeting-1' });
    expect(await v.control.toggleVideo()).toEqual({ ok: false, code: 'busy' });
    v.show({ state: 'stopping', sessionId: 'v1' });
    expect(await v.control.toggleVideo()).toEqual({ ok: false, code: 'stopping' });
    expect(v.calls).toEqual(['stop']);
  });

  test('a front window that cannot be read still records, as a Video', async () => {
    const v = video(async () => {
      throw new Error('helper: timeout');
    });
    expect(await v.control.toggleVideo()).toEqual({ ok: true });
    expect(v.asked[0]).toEqual({ title: 'Video', source: 'adhoc', channels: ['others'] });
  });
});

describe('the main language a recording starts with', () => {
  const rule = (e: CalendarEvent | undefined) => (e ? 'en' : 'auto');
  test('the one chosen where Rec was pressed, for a meeting and for none', async () => {
    const { control, asked } = setup(undefined, true, rule);
    await control.start(event.id, 'pt');
    await control.start(undefined, 'en');
    expect(asked.map((r) => r.language)).toEqual(['pt', 'en']);
  });
  test('the default of the rule when none was chosen: the record key, a click on the notification, a video', async () => {
    const { control, asked } = setup(undefined, true, rule);
    await control.start(event.id);
    await control.toggleRecord();
    await control.toggleVideo();
    expect(asked.map((r) => r.language)).toEqual(['en', 'auto', 'auto']);
  });
  test('without a rule, none', async () => {
    const { control, asked } = setup();
    await control.start(event.id);
    expect(asked[0]).not.toHaveProperty('language');
  });
});
