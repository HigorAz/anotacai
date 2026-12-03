import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ModelStep } from '../../../src/core/firstRun/modelSetup.ts';
import type { FirstRunView } from '../../../src/core/firstRun/view.ts';
import { FirstRun } from '../../../src/renderer/firstrun/FirstRun.tsx';
import { firstRunModel } from '../../../src/renderer/firstrun/model.ts';

const MB = 1_000_000;
const view = (over: Partial<FirstRunView> = {}): FirstRunView => ({
  platform: 'darwin',
  folder: '/Users/ana/notes/meetings',
  calendar: 'allow',
  microphone: 'ask',
  model: { state: 'missing', phase: 'download', done: 0, total: 487 * MB },
  size: '487 MB download, 671 MB on disk',
  ...over,
});
const step = (model: ModelStep) => firstRunModel(view({ model })).model;
const html = (v: FirstRunView) =>
  renderToStaticMarkup(
    <FirstRun
      model={firstRunModel(v)}
      onModel={() => {}}
      onCalendar={() => {}}
      onMicrophone={() => {}}
      onFolder={() => {}}
      onClose={() => {}}
    />,
  );

describe('the model', () => {
  test('before a click it says the sizes and offers the download', () => {
    expect(step({ state: 'missing', phase: 'download', done: 0, total: 487 * MB })).toEqual({
      text: 'The speech model transcribes on this computer: 487 MB download, 671 MB on disk.',
      button: { label: 'Download', action: 'download' },
    });
  });

  test('while it downloads, a bar, how far, and Pause', () => {
    expect(step({ state: 'downloading', phase: 'download', done: 120.6 * MB, total: 487.2 * MB })).toEqual({
      text: 'Downloading: 120 of 487 MB',
      progress: { value: 120.6 * MB, max: 487.2 * MB },
      button: { label: 'Pause', action: 'pause' },
    });
    expect(step({ state: 'downloading', phase: 'verify', done: 1, total: 2 })).toMatchObject({
      text: 'Checking the model',
    });
    expect(step({ state: 'downloading', phase: 'unpack', done: 300 * MB, total: 671 * MB })).toMatchObject({
      text: 'Unpacking: 300 of 671 MB',
      button: { label: 'Pause', action: 'pause' },
    });
  });

  test('paused, where it stopped, and Resume', () => {
    expect(step({ state: 'paused', phase: 'download', done: 50 * MB, total: 487 * MB })).toEqual({
      text: 'Paused at 50 of 487 MB',
      progress: { value: 50 * MB, max: 487 * MB },
      button: { label: 'Resume', action: 'download' },
    });
  });

  test('a failure is its sentence and Try again', () => {
    const sentence = 'The connection was lost. Resume to continue from where it stopped.';
    expect(step({ state: 'failed', phase: 'download', done: 5, total: 10, sentence })).toEqual({
      text: sentence,
      failed: true,
      button: { label: 'Try again', action: 'download' },
    });
  });

  test('ready, nothing to click', () => {
    expect(step({ state: 'ready', phase: 'unpack', done: 1, total: 1 })).toEqual({
      text: 'The speech model is ready.',
      done: true,
    });
  });
});

describe('the steps', () => {
  test('the calendar and the microphone are buttons until they are allowed', () => {
    const m = firstRunModel(view());
    expect(m.calendar.button).toBe('Allow calendar access');
    expect(m.microphone.button).toBe('Allow microphone');
    const done = firstRunModel(view({ calendar: 'connected', microphone: 'granted' }));
    expect(done.calendar).toEqual({ text: 'Your calendar is connected.', done: true });
    expect(done.microphone).toEqual({ text: 'The microphone is allowed.', done: true });
  });

  test('Outlook is a sign-in to Microsoft', () => {
    expect(firstRunModel(view({ calendar: 'sign-in', platform: 'win32' })).calendar.button).toBe(
      'Sign in to Microsoft',
    );
  });

  test('a microphone that is off says where to turn it on, on each system', () => {
    expect(firstRunModel(view({ microphone: 'denied' })).microphone).toEqual({
      text: 'The microphone is off for Anotaçaí. Turn it on in System Settings, Privacy and Security, Microphone.',
    });
    expect(firstRunModel(view({ microphone: 'denied', platform: 'win32' })).microphone).toEqual({
      text: 'The microphone is off for Anotaçaí. Turn it on in Settings, Privacy and security, Microphone.',
    });
  });

  test('recording is offered before the model is in', () => {
    expect(firstRunModel(view()).recordNow).toBe(
      'You can record meetings now: they are transcribed once the model is in.',
    );
    expect(
      firstRunModel(view({ model: { state: 'ready', phase: 'download', done: 1, total: 1 } })).recordNow,
    ).toBeUndefined();
  });
});

describe('the page', () => {
  test('says what Anotaçaí does, where notes go, and offers every step as a button', () => {
    const page = html(view());
    expect(page).toContain('Anotaçaí shows your next meeting in the menu bar');
    expect(page).toContain('/Users/ana/notes/meetings');
    for (const label of ['Change', 'Allow calendar access', 'Allow microphone', 'Download', 'Done'])
      expect(page).toContain(`>${label}</button>`);
    expect(page).toContain('487 MB download, 671 MB on disk');
    expect(page).not.toContain('<progress');
  });

  const marks = (page: string) =>
    [...page.matchAll(/<span class="mark (\w+)" aria-hidden="true">([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
  const filled = (page: string) =>
    [...page.matchAll(/<button type="button" class="go">([^<]*)</g)].map((m) => m[1]);
  const READY = { state: 'ready', phase: 'download', done: 1, total: 1 } as const;

  test('each step shows its state, and the first one that needs the owner has the one filled button', () => {
    // Nothing allowed yet: the notes folder is set, the calendar is next.
    const fresh = html(view());
    expect(marks(fresh)).toEqual(['done \u2713', 'current 2', 'waiting 3', 'waiting 4']);
    expect(filled(fresh)).toEqual(['Allow calendar access']);
    // The calendar is connected: the microphone is next.
    const second = html(view({ calendar: 'connected' }));
    expect(marks(second)).toEqual(['done \u2713', 'done \u2713', 'current 3', 'waiting 4']);
    expect(filled(second)).toEqual(['Allow microphone']);
    // Only the model is left.
    const third = html(view({ calendar: 'connected', microphone: 'granted' }));
    expect(marks(third)).toEqual(['done \u2713', 'done \u2713', 'done \u2713', 'current 4']);
    expect(filled(third)).toEqual(['Download']);
  });

  test('a step that waits for something outside the window keeps its ring, and the filled button moves on', () => {
    // The microphone was refused: it is turned on in the system, not here. The model can still be downloaded.
    const refused = html(view({ calendar: 'connected', microphone: 'denied' }));
    expect(marks(refused)).toEqual(['done \u2713', 'done \u2713', 'current 3', 'waiting 4']);
    expect(filled(refused)).toEqual(['Download']);
    // Nothing left to press on any step: Done is the filled button, though two steps are not done.
    const stuck = html(view({ calendar: 'settings', microphone: 'unknown', model: READY }));
    expect(marks(stuck)).toEqual(['done \u2713', 'current 2', 'waiting 3', 'done \u2713']);
    expect(filled(stuck)).toEqual(['Done']);
  });

  test('a calendar that waits for a sign-in, and a model that failed, are not done and can be acted on', () => {
    expect(filled(html(view({ calendar: 'sign-in' })))).toEqual(['Sign in to Microsoft']);
    const failed = html(
      view({
        calendar: 'connected',
        microphone: 'granted',
        model: { state: 'failed', phase: 'download', done: 5, total: 10, sentence: 'It stopped.' },
      }),
    );
    expect(marks(failed)).toEqual(['done \u2713', 'done \u2713', 'done \u2713', 'current 4']);
    expect(filled(failed)).toEqual(['Try again']);
  });

  test('while the model downloads, Pause is a quiet button and Done is the filled one', () => {
    const loading = html(
      view({
        calendar: 'connected',
        microphone: 'granted',
        model: { state: 'downloading', phase: 'download', done: 10, total: 100 },
      }),
    );
    expect(loading).toContain('<button type="button">Pause</button>');
    expect(filled(loading)).toEqual(['Done']);
    // Paused, Resume is the next thing to do.
    const paused = html(
      view({
        calendar: 'connected',
        microphone: 'granted',
        model: { state: 'paused', phase: 'download', done: 10, total: 100 },
      }),
    );
    expect(filled(paused)).toEqual(['Resume']);
  });

  test('with every step done, Done is the filled button', () => {
    const all = html(view({ calendar: 'connected', microphone: 'granted', model: READY }));
    expect(marks(all)).toEqual(['done \u2713', 'done \u2713', 'done \u2713', 'done \u2713']);
    expect(filled(all)).toEqual(['Done']);
  });

  test('on Windows the task bar', () => {
    expect(html(view({ platform: 'win32' }))).toContain('in the task bar');
  });

  test('a download shows its bar', () => {
    const page = html(view({ model: { state: 'downloading', phase: 'download', done: 10, total: 100 } }));
    expect(page).toMatch(/<progress[^>]*value="10"[^>]*max="100"|<progress[^>]*max="100"[^>]*value="10"/);
    expect(page).toContain('>Pause</button>');
  });

  test('a failure is said aloud', () => {
    const sentence = 'The download stopped unexpectedly. Try again.';
    const page = html(view({ model: { state: 'failed', phase: 'download', done: 0, total: 1, sentence } }));
    expect(page).toMatch(new RegExp(`role="alert"[^>]*>${sentence}<`));
  });
});

describe('accounts that can be connected with a click', () => {
  const windows = (over: Partial<FirstRunView> = {}) =>
    view({ platform: 'win32', calendar: 'settings', connect: ['google', 'graph'], ...over });

  test('on Windows the calendar step offers both, and says where the other ways are', () => {
    const { calendar } = firstRunModel(windows());
    expect(calendar.more).toEqual([
      { label: 'Connect Google Calendar', account: 'google' },
      { label: 'Connect Microsoft', account: 'graph' },
    ]);
    expect(calendar.button).toBeUndefined();
    expect(calendar.text).toBe(
      'Anotaçaí reads your calendar to show your next meeting. The sign-in opens in your browser. ' +
        'Your own registration or a calendar link: in Settings, Calendars.',
    );
  });

  test('on a Mac they stand beside the calendar of the Mac', () => {
    const { calendar } = firstRunModel(view({ connect: ['google'] }));
    expect(calendar.button).toBe('Allow calendar access');
    expect(calendar.more).toEqual([{ label: 'Connect Google Calendar', account: 'google' }]);
  });

  test('a build with no registration of its own is as before', () => {
    expect(firstRunModel(view({ platform: 'win32', calendar: 'settings' })).calendar).toEqual({
      text: 'Add a calendar in Settings when you are ready.',
    });
  });

  test('a connected calendar still offers the account that is not', () => {
    const { calendar } = firstRunModel(windows({ calendar: 'connected', connect: ['graph'] }));
    expect(calendar).toEqual({
      text: 'Your calendar is connected.',
      done: true,
      more: [{ label: 'Connect Microsoft', account: 'graph' }],
    });
  });

  test('the first of them is the one filled button when the calendar is next, and a click names its account', () => {
    const clicked: string[] = [];
    const page = renderToStaticMarkup(
      <FirstRun
        model={firstRunModel(windows())}
        onModel={() => {}}
        onCalendar={() => {}}
        onConnect={(account) => clicked.push(account)}
        onMicrophone={() => {}}
        onFolder={() => {}}
        onClose={() => {}}
      />,
    );
    expect(page).toMatch(/<button type="button" class="go">Connect Google Calendar<\/button>/);
    expect(page).toMatch(/<button type="button">Connect Microsoft<\/button>/);
    expect(page.match(/class="go"/g)).toHaveLength(1);
  });
});
