import { describe, expect, test, vi } from 'vitest';
import { CaptureFailed } from '../../../src/core/recording/captureProtocol.ts';
import {
  connectNotices,
  createNoticeDesk,
  NOTICE_LINES,
  noticeTexts,
} from '../../../src/core/recording/notices.ts';
import { REQUEST, settled, World } from './fakes.ts';

vi.setConfig({ testTimeout: 10_000 });

const SEC = 16_000;
const TALK = 3000;

// The real recording service on its fake clock, with the desk listening as the app has it. The service is given
// the owner's time multiplied by the desk's factor, as the app gives it.
async function world(stopAfterSilenceSec = 60, more: { callLive?: () => boolean } = {}) {
  const w = new World();
  const told: string[] = [];
  const desk = createNoticeDesk({
    platform: 'darwin',
    stopAfterSec: () => stopAfterSilenceSec,
    notify: (text) => told.push(text),
    ...more,
  });
  Object.defineProperty(w, 'settings', {
    get: () => ({ stopAfterSilenceSec: stopAfterSilenceSec * desk.factor() }),
  });
  let changes = 0;
  w.service.on((e) => {
    if (e.type === 'change' && desk.see(e.status)) changes++;
  });
  await w.service.start(REQUEST);
  await settled();
  async function hear(seconds: number, me: number, others: number) {
    for (let i = 0; i < seconds; i++) {
      await w.pass(1000);
      const at = { run: w.source.run(), offset: w.source.place() - SEC };
      w.source.raw('me', new Int16Array(SEC).fill(me), at);
      w.source.raw('others', new Int16Array(SEC).fill(others), at);
    }
    await settled();
  }
  /** The transcription heard the recording up to where it is, and nobody has spoken for `sec`. */
  async function quiet(sec: number) {
    const { sessionId, recordedMs } = w.service.status();
    w.service.speech(sessionId ?? '', {
      quietSec: sec,
      placeSec: recordedMs / 1000,
      spokeAtSec: recordedMs / 1000 - sec,
    });
    await settled();
  }
  return { w, desk, told, hear, quiet, changes: () => changes };
}

const codes = (desk: ReturnType<typeof createNoticeDesk>) => desk.shown().map((n) => n.code);

describe('the stop suggestion', () => {
  test('is told once when it comes, and shown while it holds, with Stop and Keep recording', async () => {
    const { desk, told, hear, quiet, changes } = await world();
    await hear(100, TALK, TALK);
    await quiet(55);
    expect(told).toEqual([]);
    expect(desk.shown()).toEqual([]);
    await quiet(60);
    const stop = noticeTexts('darwin', 60).stopSuggested;
    expect(told).toEqual([stop]);
    expect(desk.shown()).toEqual([{ code: 'stopSuggested', text: stop, actions: ['stop', 'keep'] }]);
    const shownAt = changes();
    // Not again at every word of the transcription while it holds.
    await quiet(90);
    await quiet(120);
    expect(told).toEqual([stop]);
    expect(changes()).toBe(shownAt);
    // Someone speaks: it is gone; silence again is another occurrence, after the same time.
    await quiet(0);
    expect(desk.shown()).toEqual([]);
    await quiet(60);
    expect(told).toEqual([stop, stop]);
  });

  // The owner's decision: after Keep recording it asks again only after new speech, waiting 60, 120, 240 s.
  test('Keep recording silences it for that silence; after someone spoke, the next silence must be twice as long', async () => {
    const { w, desk, told, hear, quiet } = await world();
    await hear(600, TALK, TALK);
    await quiet(60);
    expect(told).toHaveLength(1);
    expect(desk.factor()).toBe(1);
    expect(desk.keep()).toBe(true);
    expect(desk.shown()).toEqual([]);
    expect(w.service.status().state).toBe('recording');
    // The same silence goes on, for as long as it likes: not asked again.
    await quiet(300);
    await quiet(590);
    expect(told).toHaveLength(1);
    expect(desk.shown()).toEqual([]);
    expect(desk.keep()).toBe(false);
    // Someone speaks. Now 60 s are not enough: 120 s are.
    await quiet(0);
    expect(desk.factor()).toBe(2);
    await quiet(119);
    expect(told).toHaveLength(1);
    await quiet(120);
    expect(told).toEqual([noticeTexts('darwin', 60).stopSuggested, noticeTexts('darwin', 120).stopSuggested]);
    expect(codes(desk)).toEqual(['stopSuggested']);
    // Kept again, and spoken again: 240 s, and it stays at that.
    desk.keep();
    await quiet(0);
    expect(desk.factor()).toBe(4);
    await quiet(239);
    expect(told).toHaveLength(2);
    await quiet(240);
    expect(told).toHaveLength(3);
    expect(told[2]).toBe(noticeTexts('darwin', 240).stopSuggested);
    desk.keep();
    await quiet(0);
    expect(desk.factor()).toBe(4);
  });

  // Before: a suggestion that went away for a pause counted as someone having spoken, the time was doubled,
  // and the silence that had gone on through the pause was long enough for the doubled time: asked again.
  test('a pause after Keep recording is not speech: the same silence is still kept, and the time is not doubled', async () => {
    const { w, desk, told, hear, quiet } = await world();
    await hear(600, TALK, TALK);
    await quiet(130);
    desk.keep();
    w.service.pause();
    await settled();
    expect(desk.factor()).toBe(1);
    w.service.resume();
    await settled();
    await hear(200, 0, 0);
    await quiet(330);
    expect(told).toHaveLength(1);
    expect(desk.shown()).toEqual([]);
    expect(desk.factor()).toBe(1);
    // Now someone speaks: that is what ends the silence that was kept.
    await quiet(0);
    expect(desk.factor()).toBe(2);
  });

  test("without Keep recording the time stays the owner's: a silence that ended by itself asks again after the same time", async () => {
    const { desk, told, hear, quiet } = await world();
    await hear(100, TALK, TALK);
    await quiet(60);
    await quiet(0);
    await quiet(60);
    await quiet(0);
    expect(desk.factor()).toBe(1);
    expect(told).toHaveLength(2);
  });

  test("the next recording starts with the owner's time again", async () => {
    const { w, desk, told, hear, quiet } = await world();
    await hear(100, TALK, TALK);
    await quiet(60);
    desk.keep();
    await quiet(0);
    expect(desk.factor()).toBe(2);
    await w.stop();
    await w.service.start(REQUEST);
    await settled();
    expect(desk.factor()).toBe(1);
    await hear(100, TALK, TALK);
    await quiet(60);
    expect(told).toHaveLength(2);
    expect(codes(desk)).toEqual(['stopSuggested']);
  });

  test('the text says how long nobody has spoken, and nothing of a meeting that was due to end', () => {
    expect(noticeTexts('darwin', 60).stopSuggested).toBe('Nobody has spoken for 1 minute. Stop recording?');
    expect(noticeTexts('win32', 90).stopSuggested).toBe('Nobody has spoken for 90 seconds. Stop recording?');
    expect(noticeTexts('win32', 240).stopSuggested).toContain('for 4 minutes.');
  });
});

describe('no sound from the computer', () => {
  test('is told once in a session and shown while it applies, without buttons', async () => {
    const { desk, told, hear } = await world();
    await hear(19, TALK, 0);
    expect(told).toEqual([]);
    await hear(5, TALK, 0);
    const text = noticeTexts('darwin', 60).noOtherSide;
    expect(told).toEqual([text]);
    expect(desk.shown()).toEqual([{ code: 'noOtherSide', text, actions: [] }]);
    await hear(30, TALK, 0);
    expect(told).toEqual([text]);
    await hear(2, TALK, TALK);
    expect(desk.shown()).toEqual([]);
    // It comes back: shown again, told once is enough.
    await hear(30, TALK, 0);
    expect(codes(desk)).toEqual(['noOtherSide']);
    expect(told).toEqual([text]);
  });

  // The owner saw "Not hearing the other side" on a test with nothing playing: the service cannot tell a sound
  // it is not given from a computer that plays nothing. In a call there is something to hear.
  test('only while another app has the microphone: a recording with nothing playing is not told of it', async () => {
    let live = false;
    const { desk, told, hear } = await world(60, { callLive: () => live });
    await hear(60, TALK, 0);
    expect(told).toEqual([]);
    expect(desk.shown()).toEqual([]);
    expect(desk.menu()).toEqual([]);
    // A call starts: it is looked at again, shown and told.
    live = true;
    expect(desk.look()).toBe(true);
    expect(codes(desk)).toEqual(['noOtherSide']);
    expect(told).toEqual([noticeTexts('darwin', 60).noOtherSide]);
    // The call ends: it goes; it comes back with the next call, and is not told twice.
    live = false;
    expect(desk.look()).toBe(true);
    expect(desk.shown()).toEqual([]);
    live = true;
    desk.look();
    expect(codes(desk)).toEqual(['noOtherSide']);
    expect(told).toHaveLength(1);
  });

  test('looked at again with nothing changed, or before any recording, it says that nothing changed', async () => {
    const before = createNoticeDesk({ platform: 'darwin', stopAfterSec: () => 60, notify: () => {} });
    expect(before.look()).toBe(false);
    const { desk, hear } = await world();
    await hear(30, TALK, 0);
    expect(desk.look()).toBe(false);
  });

  test('the text says what is known, and where to look on each system', () => {
    expect(noticeTexts('darwin', 60).noOtherSide).toBe(
      'No sound from the computer yet. If someone is speaking, check in System Settings, Privacy and Security, Screen and System Audio Recording, that Anotaçaí is allowed under System Audio Recording Only.',
    );
    expect(noticeTexts('win32', 60).noOtherSide).toBe(
      'No sound from the computer yet. If someone is speaking, check that the sound of the call plays on this computer.',
    );
    expect(NOTICE_LINES.noOtherSide).toBe('No sound from the computer yet');
  });
});

describe('not allowed to hear the other side', () => {
  const base = {
    state: 'recording' as const,
    sessionId: 's1',
    suggestStop: false,
    noOtherSide: false,
    otherSideRefused: false,
  };
  const desk = (told: string[]) =>
    createNoticeDesk({ platform: 'darwin', stopAfterSec: () => 180, notify: (t) => told.push(t) });

  test('is told at once, once in a session, and stands for not hearing the other side', () => {
    const told: string[] = [];
    const d = desk(told);
    const text = noticeTexts('darwin', 180).otherSideRefused;
    expect(d.see({ ...base, otherSideRefused: true })).toBe(true);
    expect(told).toEqual([text]);
    expect(d.shown()).toEqual([{ code: 'otherSideRefused', text, actions: [] }]);
    expect(d.menu()).toEqual([{ label: NOTICE_LINES.otherSideRefused }]);
    // The silence that follows says nothing more.
    d.see({ ...base, otherSideRefused: true, noOtherSide: true });
    expect(codes(d)).toEqual(['otherSideRefused']);
    expect(told).toEqual([text]);
    // Back: gone. Refused again in that session: shown, not told again. A new session tells it again.
    expect(d.see(base)).toBe(true);
    expect(codes(d)).toEqual([]);
    d.see({ ...base, otherSideRefused: true });
    expect(codes(d)).toEqual(['otherSideRefused']);
    expect(told).toEqual([text]);
    d.see({ ...base, sessionId: 's2', otherSideRefused: true });
    expect(told).toEqual([text, text]);
  });

  test('says on macOS where to allow it, and is told when the window refuses', async () => {
    expect(noticeTexts('darwin', 180).otherSideRefused).toContain(
      'System Settings, Privacy and Security, Screen and System Audio Recording, under System Audio Recording Only',
    );
    // Never the list that also gives the screen: loopback works without it (G1, Screen Recording denied).
    for (const text of [noticeTexts('darwin', 180).otherSideRefused, noticeTexts('darwin', 180).noOtherSide])
      expect(text).not.toMatch(/the screen|Screen Recording\b(?! Only)/);
    expect(noticeTexts('win32', 180).otherSideRefused).not.toContain('System Settings');
    const { w, desk: d, told } = await world();
    w.reacquireAnswers = 'wait';
    w.source.lose('others');
    await settled();
    w.source.reacquireFails('others', new CaptureFailed('denied'));
    await settled();
    expect(codes(d)).toEqual(['otherSideRefused']);
    expect(told).toEqual([noticeTexts('darwin', 180).otherSideRefused]);
  });
});

test('a notice never holds the title of the meeting', async () => {
  const { told, desk, hear, quiet } = await world();
  await hear(70, TALK, 0);
  await quiet(60);
  expect(told).toHaveLength(2);
  for (const text of [...told, ...desk.shown().map((n) => n.text), ...desk.menu().map((l) => l.label)])
    expect(text).not.toContain(REQUEST.title);
});

test('the tray has a short line for each, and Keep recording under the stop suggestion', async () => {
  const { desk, hear, quiet } = await world();
  await hear(30, TALK, 0);
  expect(desk.menu()).toEqual([{ label: NOTICE_LINES.noOtherSide }]);
  await hear(40, TALK, TALK);
  expect(desk.menu()).toEqual([]);
  await quiet(60);
  expect(desk.menu()).toEqual([
    { label: NOTICE_LINES.stopSuggested },
    { label: 'Keep recording', action: 'keep' },
  ]);
  desk.keep();
  expect(desk.menu()).toEqual([]);
});

test('a notice that cannot be told changes nothing', () => {
  const desk = createNoticeDesk({
    platform: 'darwin',
    stopAfterSec: () => 60,
    notify: () => {
      throw new Error('no notifications');
    },
  });
  const none = { noOtherSide: false, otherSideRefused: false };
  expect(desk.see({ state: 'recording', sessionId: 's1', suggestStop: true, ...none })).toBe(true);
  expect(codes(desk)).toEqual(['stopSuggested']);
  expect(desk.see({ state: 'idle', suggestStop: false, ...none })).toBe(true);
  expect(desk.shown()).toEqual([]);
});

test('a status told again changes nothing: other changes of the recording come while a notice holds', () => {
  const told: string[] = [];
  const desk = createNoticeDesk({ platform: 'win32', stopAfterSec: () => 60, notify: (t) => told.push(t) });
  const holds = {
    state: 'recording' as const,
    sessionId: 's1',
    suggestStop: true,
    noOtherSide: true,
    otherSideRefused: false,
  };
  expect(desk.keep()).toBe(false);
  expect(desk.see(holds)).toBe(true);
  expect(desk.see(holds)).toBe(false);
  expect(desk.see({ ...holds, state: 'recording' })).toBe(false);
  expect(told).toHaveLength(2);
  expect(desk.keep()).toBe(true);
  expect(desk.keep()).toBe(false);
});

describe('as the app connects it', () => {
  async function app(silenceStopSec: number, more: { callLive?: () => boolean } = {}) {
    const w = new World();
    const told: string[] = [];
    const pushed: string[][] = [];
    let changed = 0;
    const notices = connectNotices({
      service: w.service,
      platform: 'darwin',
      settings: () => ({ silenceStopSec }),
      notify: (text) => told.push(text),
      told: (shown) => pushed.push(shown.map((n) => n.code)),
      changed: () => changed++,
      log: () => {},
      ...more,
    });
    // As the app gives the service its time: the owner's, longer after each Keep recording.
    Object.defineProperty(w, 'settings', { get: () => ({ stopAfterSilenceSec: notices.stopAfterSec() }) });
    await w.service.start(REQUEST);
    await settled();
    const hear = async (seconds: number, me: number, others = me) => {
      for (let i = 0; i < seconds; i++) {
        await w.pass(1000);
        const at = { run: w.source.run(), offset: w.source.place() - SEC };
        w.source.raw('me', new Int16Array(SEC).fill(me), at);
        w.source.raw('others', new Int16Array(SEC).fill(others), at);
      }
      await settled();
    };
    const quiet = async (sec: number) => {
      const { sessionId, recordedMs } = w.service.status();
      w.service.speech(sessionId ?? '', {
        quietSec: sec,
        placeSec: recordedMs / 1000,
        spokeAtSec: recordedMs / 1000 - sec,
      });
      await settled();
    };
    return { w, notices, told, pushed, hear, quiet, changes: () => changed };
  }

  test("the notice says the owner's time, and the live window hears of it", async () => {
    const { told, pushed, hear, quiet } = await app(90);
    await hear(100, TALK);
    await quiet(89);
    expect(told).toEqual([]);
    await quiet(90);
    expect(told).toEqual([noticeTexts('darwin', 90).stopSuggested]);
    expect(told[0]).toContain('for 90 seconds');
    expect(pushed).toEqual([['stopSuggested']]);
  });

  test('a listener after it, as the tray is, reads the notices of that very change', async () => {
    const { w, notices, hear, quiet } = await app(60);
    const seen: number[] = [];
    w.service.on((e) => {
      if (e.type === 'change') seen.push(notices.menu().length);
    });
    await hear(70, TALK);
    await quiet(65);
    expect(seen.at(-1)).toBe(2);
  });

  test('Stop stops only while the stop suggestion is shown', async () => {
    const { w, notices, hear, quiet } = await app(60);
    expect(notices.press('stop')).toEqual([]);
    expect(w.service.status().state).toBe('recording');
    await hear(70, TALK);
    await quiet(65);
    expect(notices.shown().map((n) => n.code)).toEqual(['stopSuggested']);
    notices.press('stop');
    expect(w.service.status().state).toBe('stopping');
  });

  test('Keep recording hides it, tells the live window and the tray, and the recording goes on', async () => {
    const { w, notices, pushed, hear, quiet, changes } = await app(60);
    await hear(70, TALK);
    await quiet(65);
    const before = changes();
    expect(notices.press('keep')).toEqual([]);
    expect(pushed.at(-1)).toEqual([]);
    expect(changes()).toBe(before + 1);
    expect(notices.menu()).toEqual([]);
    expect(notices.press('stop')).toEqual([]);
    expect(w.service.status().state).toBe('recording');
    // Nothing to keep: nothing is told.
    notices.press('keep');
    expect(changes()).toBe(before + 1);
  });

  test('the time the service is given grows with each Keep recording that was followed by speech', async () => {
    const { notices, hear, quiet } = await app(60);
    expect(notices.stopAfterSec()).toBe(60);
    await hear(300, TALK);
    await quiet(60);
    notices.press('keep');
    expect(notices.stopAfterSec()).toBe(60); // the silence that was kept is still on
    await quiet(0);
    expect(notices.stopAfterSec()).toBe(120);
    await quiet(120);
    expect(notices.shown().map((n) => n.code)).toEqual(['stopSuggested']);
  });

  test('a change of who has the microphone is looked at: the live window and the tray hear of what changed', async () => {
    let live = false;
    const { notices, pushed, hear, changes } = await app(60, { callLive: () => live });
    await hear(60, TALK, 0);
    expect(pushed).toEqual([]);
    const before = changes();
    live = true;
    notices.look();
    expect(pushed).toEqual([['noOtherSide']]);
    expect(changes()).toBe(before + 1);
    // Nothing changed: nobody is told.
    notices.look();
    expect(pushed).toHaveLength(1);
    expect(changes()).toBe(before + 1);
  });
});
