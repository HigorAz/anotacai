import { describe, expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../../src/core/calendar/accounts.ts';
import type { CalendarView } from '../../../../src/core/calendar/view.ts';
import { createFirstRun, type FirstRunDeps } from '../../../../src/core/firstRun/firstRun.ts';
import type { FirstRunView } from '../../../../src/core/firstRun/view.ts';

const calendarView = (actions: Partial<CalendarView['actions']> = {}): CalendarView => ({
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [],
  actions: { allow: false, accounts: NO_ACCOUNTS, ...actions },
});

function world(over: Partial<FirstRunDeps> = {}) {
  const did: string[] = [];
  const pushed: FirstRunView[] = [];
  let open = false;
  let mic = 'not-determined';
  let calendar = calendarView({ allow: true });
  let folder: string | undefined;
  let finish = () => {};
  const deps: FirstRunDeps = {
    platform: 'darwin',
    home: '/Users/ana',
    meetingsFolder: () => folder,
    calendar: {
      view: () => calendar,
      allow: async () => {
        did.push('allow');
        calendar = calendarView();
      },
      connect: async () => {
        did.push('sign-in');
      },
    },
    microphone: {
      status: () => mic,
      ask: async () => {
        did.push('ask');
        mic = 'granted';
        return true;
      },
    },
    chooseFolder: async (current) => {
      did.push(`choose ${current}`);
      return { canceled: false, filePaths: ['/Users/ana/Notes'] };
    },
    saveFolder: (patch) => {
      did.push(`save ${patch.meetingsFolder}`);
      folder = patch.meetingsFolder;
    },
    ensure: (_progress, signal) => {
      did.push('download');
      signal.addEventListener('abort', () => did.push('abort'));
      return new Promise<string>((done) => {
        finish = () => done('/real/models');
      });
    },
    now: () => 0,
    present: false,
    arrived: (dir) => did.push(`arrived ${dir}`),
    modelChanged: () => did.push('model changed'),
    window: {
      show: () => {
        did.push('show');
        open = true;
      },
      close: () => {
        did.push('close');
        open = false;
      },
      isOpen: () => open,
      push: (view) => pushed.push(view),
    },
    ...over,
  };
  return {
    first: createFirstRun(deps),
    did,
    pushed,
    finish: () => finish(),
    setMic: (s: string) => (mic = s),
  };
}

const flush = () => new Promise((done) => setTimeout(done, 0));

describe('the first-run window', () => {
  test('opening it and reading it asks for nothing and downloads nothing', () => {
    const w = world();
    w.first.open();
    const view = w.first.handlers['firstrun:get']();
    expect(w.did).toEqual(['show']);
    expect(view).toEqual({
      platform: 'darwin',
      folder: '/Users/ana/notes/meetings',
      calendar: 'allow',
      microphone: 'ask',
      model: { state: 'missing', phase: 'download', done: 0, total: 487_134_290 },
      size: '487 MB download, 671 MB on disk',
    });
  });

  test('the microphone is asked on its click, once macOS can ask, and never on Windows', async () => {
    const w = world();
    expect((await w.first.handlers['firstrun:microphone']()).microphone).toBe('granted');
    expect(await w.first.handlers['firstrun:microphone']()).toMatchObject({ microphone: 'granted' });
    expect(w.did).toEqual(['ask']);
    const win = world({ platform: 'win32' });
    expect((await win.first.handlers['firstrun:microphone']()).microphone).toBe('unknown');
    expect(win.did).toEqual([]);
  });

  test('a microphone that was refused is not asked again', async () => {
    const w = world();
    w.setMic('denied');
    expect((await w.first.handlers['firstrun:microphone']()).microphone).toBe('denied');
    expect(w.did).toEqual([]);
  });

  test('the calendar click allows the calendar of the Mac, or signs in to Microsoft, or does nothing', async () => {
    const w = world();
    expect((await w.first.handlers['firstrun:calendar']()).calendar).toBe('settings');
    expect(w.did).toEqual(['allow']);
    const clicks: string[] = [];
    const calendarWith = (actions: Partial<CalendarView['actions']>) => ({
      view: () => calendarView(actions),
      allow: async () => {
        clicks.push('allow');
      },
      connect: async (account: string, id?: string) => {
        clicks.push(`sign-in ${account} ${id}`);
      },
    });
    const needs = {
      ...NO_ACCOUNTS,
      graph: {
        connect: true,
        own: false,
        full: false,
        list: [{ id: 'main', name: 'ana@example.com', calendarId: 'graph', state: 'needs-auth' as const }],
      },
    };
    await world({ calendar: calendarWith({ accounts: needs }) }).first.handlers['firstrun:calendar']();
    expect(clicks).toEqual(['sign-in graph main']);
    await world({ calendar: calendarWith({}) }).first.handlers['firstrun:calendar']();
    expect(clicks).toEqual(['sign-in graph main']);
  });

  test('the accounts that can be connected are offered, and only those are signed in to from here', async () => {
    const clicks: string[] = [];
    const can = { connect: true, own: false, full: false, list: [] };
    const accounts = { ...NO_ACCOUNTS, google: can };
    const w = world({
      calendar: {
        view: () => calendarView({ accounts }),
        allow: async () => {},
        connect: async (account) => {
          clicks.push(`sign-in ${account}`);
        },
      },
    });
    expect(w.first.view().connect).toEqual(['google']);
    await w.first.handlers['firstrun:connect']('google');
    await w.first.handlers['firstrun:connect']('graph');
    expect(clicks).toEqual(['sign-in google']);
    // A service an account is connected of already is not offered here: more are added in Settings.
    const one = { ...can, list: [{ id: 'main', name: 'a', calendarId: 'google', state: 'ok' as const }] };
    const connected = world({
      calendar: {
        view: () => calendarView({ accounts: { ...NO_ACCOUNTS, google: one } }),
        allow: async () => {},
        connect: async () => {},
      },
    });
    expect(connected.first.view()).not.toHaveProperty('connect');
    // A build with no registration of its own offers none.
    expect(world().first.view()).not.toHaveProperty('connect');
  });

  test('a folder that is chosen is saved; a cancel changes nothing', async () => {
    const w = world();
    expect((await w.first.handlers['firstrun:folder']()).folder).toBe('/Users/ana/Notes');
    expect(w.did).toEqual(['choose /Users/ana/notes/meetings', 'save /Users/ana/Notes']);
    const cancel = world({ chooseFolder: async () => ({ canceled: true, filePaths: [] }) });
    expect((await cancel.first.handlers['firstrun:folder']()).folder).toBe('/Users/ana/notes/meetings');
    expect(cancel.did).toEqual([]);
  });

  test('download and pause go to the model, and the open window hears each change', async () => {
    const w = world();
    w.first.open();
    expect(w.first.handlers['firstrun:download']().model.state).toBe('downloading');
    expect(w.first.handlers['firstrun:pause']().model.state).toBe('paused');
    expect(w.first.handlers['firstrun:download']().model.state).toBe('downloading');
    w.finish();
    await flush();
    expect(w.did).toEqual(['show', 'download', 'abort', 'download', 'model changed', 'arrived /real/models']);
    expect(w.pushed.map((v) => v.model.state)).toEqual(['downloading', 'paused', 'downloading', 'ready']);
  });

  test('a closed window hears nothing, and the download goes on', async () => {
    const w = world();
    w.first.open();
    w.first.handlers['firstrun:download']();
    expect(w.first.handlers['firstrun:close']()).toBeUndefined();
    w.finish();
    await flush();
    expect(w.did).toEqual(['show', 'download', 'close', 'model changed', 'arrived /real/models']);
    expect(w.pushed.map((v) => v.model.state)).toEqual(['downloading']);
  });

  test('refresh tells the open window what changed elsewhere', () => {
    const w = world();
    w.first.refresh();
    expect(w.pushed).toEqual([]);
    w.first.open();
    w.first.refresh();
    expect(w.pushed).toHaveLength(1);
  });

  test('the tray offers the window while the model is missing', async () => {
    const w = world();
    const line = w.first.trayLine();
    expect(line?.label).toBe('Set up Anotaçaí...');
    line?.click();
    expect(w.did).toEqual(['show']);
    w.first.handlers['firstrun:download']();
    w.finish();
    await flush();
    expect(w.first.trayLine()).toBeUndefined();
    expect(world({ present: true }).first.trayLine()).toBeUndefined();
  });
});
