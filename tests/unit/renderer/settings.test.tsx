import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import type { CalendarView } from '../../../src/core/calendar/view.ts';
import type { DictationView, PasteResult } from '../../../src/core/dictation/setup.ts';
import { defaultSettings, type Settings } from '../../../src/core/settings/schema.ts';
import {
  ACCESS_TEXT,
  afterFeedSave,
  briefLeadChoices,
  DEFAULT_DAILY_FOLDER,
  dailyFolderPatch,
  FILTERS,
  feedProblemText,
  filterPatch,
  graphPatch,
  HOTKEYS,
  hotkeyPatch,
  hotkeyPress,
  hotkeyProblemsOf,
  leadChoices,
  PAGES,
  PASTE_TEXT,
  providerLines,
  UNUSABLE_KEY,
} from '../../../src/renderer/settings/model.ts';
import { SettingsPage } from '../../../src/renderer/settings/SettingsPage.tsx';
import type { ClaudeView, FolderView } from '../../../src/shared/ipc.ts';

const CALENDAR: CalendarView = {
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [
    { id: 'eventkit', state: 'needs-auth', attendeesKnown: true, detail: 'calendar access not granted yet' },
    { id: 'graph', state: 'ok', attendeesKnown: true, lastSync: '2026-11-24T13:00:00Z' },
  ],
  actions: { allow: true, accounts: NO_ACCOUNTS },
};
const INFO = { version: '0.1.0', commit: '0123456789abcdef', platform: 'darwin' };

const page = (
  name: (typeof PAGES)[number]['id'],
  settings: Settings = defaultSettings(),
  calendar = CALENDAR,
  hotkeyProblems: { setting: 'hotkeyJoin' | 'hotkeyRecord' | 'hotkeyPause'; problem: string }[] = [],
  folders: FolderView | undefined = undefined,
  claude: ClaudeView | undefined = undefined,
) =>
  renderToStaticMarkup(
    <SettingsPage
      page={name}
      settings={settings}
      calendar={calendar}
      info={INFO}
      folders={folders}
      claude={claude}
      problems={[]}
      hotkeyProblems={hotkeyProblems}
      onPage={() => {}}
      actions={{
        set: () => {},
        saveFeed: async () => ({ problems: [] }),
        preview: async () => ({ matches: [], unsure: [] }),
        list: async () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
        removeFeed: () => {},
        allow: () => {},
        refresh: () => {},
        claude: {
          saveKey: async () => ({ keySet: true, cliFound: false }),
          removeKey: () => {},
          findCli: () => {},
          chooseCli: () => {},
        },
      }}
    />,
  );

describe('the model', () => {
  test('the pages', () => {
    expect(PAGES.map((p) => p.label)).toEqual([
      'Calendars',
      'Filters',
      'Reminders',
      'Rules',
      'Recording',
      'Vocabulary',
      'Notes',
      'Claude',
      'Hotkeys',
      'Dictation',
      'Meeting files',
      'Speakers',
      'About',
    ]);
  });

  test('a filter changes only its own key', () => {
    expect(FILTERS.map((f) => f.key)).toEqual([
      'hideDeclined',
      'hideAllDay',
      'hideCancelled',
      'hideTentative',
      'hideLinkless',
    ]);
    expect(filterPatch('hideTentative', true)).toEqual({ filters: { hideTentative: true } });
  });

  test('the brief lead: the usual choices in minutes, and the one set when it is another', () => {
    expect(briefLeadChoices(10).map((c) => c.min)).toEqual([5, 10, 15, 30, 60]);
    expect(briefLeadChoices(10)[1]?.label).toBe('10 minutes before');
    expect(briefLeadChoices(1)[0]?.label).toBe('1 minute before');
    expect(briefLeadChoices(7).map((c) => c.min)).toEqual([5, 7, 10, 15, 30, 60]);
  });

  test('the daily folder: an absolute path is saved, anything else says why and saves nothing', () => {
    expect(dailyFolderPatch('  /Users/ana/notes/daily ')).toEqual({
      patch: { dailyFolder: '/Users/ana/notes/daily' },
    });
    expect(dailyFolderPatch('C:\\Users\\ana\\daily')).toEqual({
      patch: { dailyFolder: 'C:\\Users\\ana\\daily' },
    });
    expect(dailyFolderPatch('notes/daily')).toEqual({ problem: 'The folder must be a full path.' });
    expect(dailyFolderPatch(`/${'a'.repeat(1024)}`)).toEqual({ problem: 'The path is too long.' });
    expect(dailyFolderPatch('   ')).toEqual({});
  });

  test('the reminder lead: the usual choices, and the one set when it is another', () => {
    expect(leadChoices(60).map((c) => [c.sec, c.label])).toEqual([
      [0, 'When it starts'],
      [30, '30 seconds before'],
      [60, '1 minute before'],
      [120, '2 minutes before'],
      [300, '5 minutes before'],
      [600, '10 minutes before'],
    ]);
    expect(leadChoices(90).map((c) => c.sec)).toEqual([0, 30, 60, 90, 120, 300, 600]);
    expect(leadChoices(90).find((c) => c.sec === 90)?.label).toBe('90 seconds before');
  });

  test('a hotkey is saved when it can be used or is empty, and says why not otherwise', () => {
    expect(HOTKEYS.map((h) => [h.setting, h.label])).toEqual([
      ['hotkeyJoin', 'Join the next meeting'],
      ['hotkeyRecord', 'Start or stop recording'],
      ['hotkeyPause', 'Pause recording'],
      ['hotkeyVideo', "Record a video's sound, without the microphone"],
      ['hotkeyDictate', 'Dictate: hold to talk, or tap to start and tap to stop'],
    ]);
    const settings = defaultSettings();
    expect(hotkeyPatch(settings, 'hotkeyJoin', ' Control+Alt+K ')).toEqual({
      patch: { hotkeyJoin: 'Control+Alt+K' },
    });
    expect(hotkeyPatch(settings, 'hotkeyJoin', '')).toEqual({ patch: { hotkeyJoin: '' } });
    expect(hotkeyPatch(settings, 'hotkeyJoin', 'K')).toEqual({ problem: 'needs a modifier' });
    expect(hotkeyPatch(settings, 'hotkeyPause', 'Alt+Control+J')).toEqual({
      problem: 'the same keys as Join the next meeting',
    });
  });

  const press = (code: string, over: Record<string, boolean> = {}) => ({
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...over,
  });

  test('a press in a hotkey field: keys are saved, Escape keeps it, Backspace turns it off, Tab leaves', () => {
    const s = defaultSettings();
    const keys = press('KeyK', { ctrlKey: true, altKey: true });
    expect(hotkeyPress(s, 'hotkeyRecord', keys, 'darwin')).toEqual({
      kind: 'save',
      patch: { hotkeyRecord: 'Control+Alt+K' },
    });
    expect(hotkeyPress(s, 'hotkeyRecord', press('Escape'), 'darwin')).toEqual({ kind: 'cancel' });
    expect(hotkeyPress(s, 'hotkeyRecord', press('Escape', { ctrlKey: true }), 'darwin')).toEqual({
      kind: 'cancel',
    });
    for (const code of ['Backspace', 'Delete'])
      expect(hotkeyPress(s, 'hotkeyRecord', press(code), 'darwin')).toEqual({
        kind: 'save',
        patch: { hotkeyRecord: '' },
      });
    expect(hotkeyPress(s, 'hotkeyRecord', press('Tab'), 'darwin')).toEqual({ kind: 'pass' });
    expect(hotkeyPress(s, 'hotkeyRecord', press('Tab', { shiftKey: true }), 'darwin')).toEqual({
      kind: 'pass',
    });
    expect(hotkeyPress(s, 'hotkeyRecord', press('ControlLeft', { ctrlKey: true }), 'darwin')).toEqual({
      kind: 'wait',
    });
  });

  test('a press that cannot be a hotkey says why, and nothing is saved', () => {
    const s = defaultSettings();
    expect(hotkeyPress(s, 'hotkeyRecord', press('KeyK'), 'darwin')).toEqual({
      kind: 'problem',
      problem: 'needs a modifier',
    });
    expect(hotkeyPress(s, 'hotkeyPause', press('KeyJ', { ctrlKey: true, altKey: true }), 'darwin')).toEqual({
      kind: 'problem',
      problem: 'the same keys as Join the next meeting',
    });
    expect(hotkeyPress(s, 'hotkeyRecord', press('NumpadAdd', { ctrlKey: true }), 'darwin')).toEqual({
      kind: 'problem',
      problem: UNUSABLE_KEY,
    });
  });

  test('the problems of the hotkeys as saved: duplicates, and those another app holds', () => {
    const settings = { ...defaultSettings(), hotkeyPause: 'Control+Alt+J' };
    expect(hotkeyProblemsOf(settings, ['hotkeyRecord'])).toEqual([
      { setting: 'hotkeyPause', problem: 'the same keys as Join the next meeting' },
      { setting: 'hotkeyRecord', problem: 'another app has these keys' },
    ]);
  });

  test('a feed that was added clears the form; one that was refused keeps it and says why plainly', () => {
    const form = { name: 'Home', address: 'http://example.com/a.ics' };
    expect(afterFeedSave(form, { problems: [] })).toEqual({ form: { name: '', address: '' } });
    expect(afterFeedSave(form, { problems: ['address'] })).toEqual({
      form,
      problem: 'The address must be an https link to a calendar.',
    });
  });

  test.each([
    [['name'], 'Give the calendar a name.'],
    [['address'], 'The address must be an https link to a calendar.'],
    [['secret'], 'The address could not be kept in the system keychain.'],
    [['id'], 'That calendar link is not there any more.'],
    [['changed'], 'The settings changed meanwhile. Try again.'],
    [['name', 'address'], 'Give the calendar a name. The address must be an https link to a calendar.'],
  ])('a feed refused for %j says %s', (problems, text) => {
    expect(feedProblemText(problems)).toBe(text);
  });

  test('the Microsoft app: empty fields are left out', () => {
    expect(graphPatch(' abc ', '')).toEqual({ calendars: { graph: { clientId: 'abc' } } });
    expect(graphPatch('', '')).toEqual({ calendars: { graph: {} } });
    expect(graphPatch('abc', 'contoso.example')).toEqual({
      calendars: { graph: { clientId: 'abc', tenant: 'contoso.example' } },
    });
  });

  test('each calendar with what it says', () => {
    expect(providerLines(CALENDAR)).toEqual([
      { id: 'eventkit', name: 'Calendar of this Mac', state: 'calendar access not granted yet' },
      { id: 'graph', name: 'Microsoft 365', state: 'Working' },
    ]);
  });
});

describe('SettingsPage', () => {
  test('calendars: allow, sign out, the feeds by name, and the Teams switch', () => {
    const settings = defaultSettings();
    settings.calendars.feeds = [{ id: 'home', name: 'Home' }];
    const shown = page('calendars', settings);
    expect(shown).toContain('Allow calendar...');
    expect(shown).not.toContain('Sign out of Microsoft');
    expect(shown).toContain('value="Home"');
    expect(shown).toContain('>Remove<');
    expect(shown).toContain('Add a calendar link');
    expect(shown).toContain('Open Teams meetings in the Teams app');
  });

  test('filters: one switch each, as they are set', () => {
    const shown = page('filters');
    for (const f of FILTERS) expect(shown).toContain(f.label);
    expect(shown).toMatch(/<input type="checkbox" name="hideDeclined" checked=""/);
    expect(shown).toMatch(/<input type="checkbox" name="hideTentative"\/>/);
  });

  test('reminders: the lead as it is set', () => {
    expect(page('reminders')).toMatch(/<button[^>]*name="reminderLeadSec"[^>]*>1 minute before<\/button>/);
    expect(page('reminders')).not.toContain('<select');
  });

  test('notes: the brief and the digest, each with its switch, the lead and the folder as set', () => {
    const shown = page('notes', { ...defaultSettings(), dailyFolder: '/Users/ana/notes/daily' });
    expect(shown).toMatch(/<input type="checkbox" name="briefs" checked=""/);
    expect(shown).toMatch(/<input type="checkbox" name="digest" checked=""/);
    expect(shown).toMatch(/<button[^>]*name="briefLeadMin"[^>]*>10 minutes before<\/button>/);
    expect(shown).toContain('value="/Users/ana/notes/daily"');
    expect(shown).toContain('>Use the default folder<');
    const off = page('notes', { ...defaultSettings(), briefs: false, digest: false });
    expect(off).toMatch(/<input type="checkbox" name="briefs"\/>/);
    expect(off).toMatch(/<input type="checkbox" name="digest"\/>/);
    expect(off).not.toContain('Use the default folder');
  });

  test.each([
    ['darwin', '/Users/ana/notes/daily'],
    ['win32', 'C:\\Users\\ana\\Anotacai\\daily'],
  ])('notes on %s: with no folder set, the default one of the system is shown', (_system, daily) => {
    const folders = { meetings: '/m', daily, dailyDefault: daily };
    const shown = page('notes', defaultSettings(), CALENDAR, [], folders);
    expect(shown).toContain(`The default folder is used: <code>${daily}</code>`);
  });

  test('the daily folder goes back to the default by a patch the settings take', () => {
    expect(DEFAULT_DAILY_FOLDER).toEqual({ dailyFolder: null });
  });

  test('hotkeys: what is wrong with each, a duplicate or one another app holds', () => {
    const shown = page('hotkeys', { ...defaultSettings(), hotkeyPause: 'Control+Alt+J' }, CALENDAR, [
      { setting: 'hotkeyRecord', problem: 'another app has these keys' },
      { setting: 'hotkeyPause', problem: 'the same keys as Join the next meeting' },
    ]);
    expect(shown).toContain('another app has these keys');
    expect(shown).toContain('the same keys as Join the next meeting');
  });

  test('hotkeys: each with its keys, read only: a click listens for the keys, and one that is off says so', () => {
    const shown = page('hotkeys', { ...defaultSettings(), hotkeyPause: '' });
    expect(shown).toContain('value="Control+Alt+J"');
    expect(shown).toContain('Join the next meeting');
    expect(shown).toContain('readOnly=""');
    expect(shown).toContain('placeholder="Off"');
    expect(shown).toContain('Click a hotkey, then press its keys');
  });

  test('meeting files: the folder they go to, and a warning when a sync service holds it', () => {
    const synced = page('meetings', defaultSettings(), CALENDAR, [], {
      meetings: '/Users/ana/Dropbox/notes',
      sync: 'Dropbox',
    });
    expect(synced).toContain('<code>/Users/ana/Dropbox/notes</code>');
    expect(synced).toContain(
      '<p class="problem" role="alert">This folder is in Dropbox. Meeting files hold whole transcripts, so they are copied to Dropbox too.</p>',
    );
    const plain = page('meetings', defaultSettings(), CALENDAR, [], {
      meetings: '/Users/ana/notes/meetings',
    });
    expect(plain).toContain('<code>/Users/ana/notes/meetings</code>');
    expect(plain).not.toContain('role="alert"');
  });

  test('about: the version and the commit of the build', () => {
    const shown = page('about');
    expect(shown).toContain('0.1.0');
    expect(shown).toContain('0123456789abcdef');
  });

  test('a feed name from the file is text, never markup', () => {
    const settings = defaultSettings();
    settings.calendars.feeds = [{ id: 'x', name: '"><img src=x>' }];
    expect(page('calendars', settings)).not.toContain('<img');
  });
});

describe('the Claude page', () => {
  test('the backend, where Claude Code is, whether a key is set, the model and the default decision', () => {
    const shown = page('claude', defaultSettings(), CALENDAR, [], undefined, {
      keySet: false,
      cliFound: true,
      cliPath: '/Users/ana/.local/bin/claude',
    });
    expect(shown).toContain('Claude Code on this computer');
    expect(shown).toContain('The Claude API, with a key');
    expect(shown).toContain('Found at <code>/Users/ana/.local/bin/claude</code>');
    expect(shown).toContain('No API key is set.');
    expect(shown).toMatch(
      /<input[^>]*name="apiKey"[^>]*type="password"|<input[^>]*type="password"[^>]*name="apiKey"/,
    );
    expect(shown).toContain('value="claude-opus-5-5"');
    expect(shown).toContain('Only the text of a meeting you allow is sent to Claude.');
  });

  test('summaries are one switch, off by default, and on asks for each meeting', () => {
    const view = { keySet: false, cliFound: false };
    const off = page('claude', defaultSettings(), CALENDAR, [], undefined, view);
    const box = /<input[^>]*type="checkbox"[^>]*name="summaries"[^>]*>/;
    expect(off).toMatch(box);
    expect(box.exec(off)?.[0]).not.toContain('checked');
    expect(off).toContain('Off: nothing is sent to Claude and nothing is asked, whatever the rules say.');
    expect(off).not.toContain('Always');
    const on = page('claude', { ...defaultSettings(), summaries: 'ask' }, CALENDAR, [], undefined, view);
    expect(box.exec(on)?.[0]).toContain('checked');
    expect(on).toContain('Each meeting is asked first.');
  });

  test('a key that is set is never shown, only that it is there', () => {
    const shown = page('claude', { ...defaultSettings(), summaryBackend: 'api' }, CALENDAR, [], undefined, {
      keySet: true,
      cliFound: false,
    });
    expect(shown).toContain('An API key is set.');
    expect(shown).toContain('Remove the key');
    expect(shown).toContain('Claude Code was not found.');
    expect(shown).toContain('>Choose...</button>');
    expect(shown).not.toMatch(/name="apiKey"[^>]*value="[^"]/);
  });
});

describe('the Dictation page', () => {
  const dictation = (view?: DictationView, pasteTest?: PasteResult | 'waiting') =>
    renderToStaticMarkup(
      <SettingsPage
        page="dictation"
        settings={defaultSettings()}
        calendar={CALENDAR}
        info={INFO}
        folders={undefined}
        claude={undefined}
        problems={[]}
        hotkeyProblems={[]}
        onPage={() => {}}
        {...(view && { dictation: view })}
        {...(pasteTest && { pasteTest })}
        actions={{
          set: () => {},
          saveFeed: async () => ({ problems: [] }),
          preview: async () => ({ matches: [], unsure: [] }),
          list: async () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
          removeFeed: () => {},
          allow: () => {},
          refresh: () => {},
          claude: {
            saveKey: async () => ({ keySet: true, cliFound: false }),
            removeKey: () => {},
            findCli: () => {},
            chooseCli: () => {},
          },
          dictation: { allow: () => {}, testPaste: () => {} },
        }}
      />,
    );

  test('the key and how it works, and the sound switch as set', () => {
    const html = dictation({ supported: true, accessibility: 'allowed' });
    expect(html).toContain(
      'Hold ⌃⌥D and talk, then let go; or tap it, talk, and tap it again. Escape drops it.',
    );
    expect(html).toContain('<input type="checkbox" name="dictationSound" checked=""/>');
    // The words while they are spoken: on unless the owner turns it off.
    expect(html).toContain('<input type="checkbox" name="dictationLive" checked=""/>');
    expect(html).toContain('Show the words while I speak');
    expect(html).toContain('asks the system to leave the strip out of screen sharing and screenshots');
    expect(html).toContain('Dictation listens with the microphone chosen on the Recording page.');
    expect(html).toContain('is not kept');
  });

  test('not allowed yet: says so, with Allow and Test paste', () => {
    const html = dictation({ supported: true, accessibility: 'not-allowed' });
    expect(html).toContain('Accessibility is not allowed for Anotaçaí yet.');
    expect(html).toContain('>Allow...</button>');
    expect(html).toContain('>Test paste</button>');
    // What the permission is used for, all of it: it is no longer only the paste.
    expect(html).toContain('uses it to paste the text you');
    expect(html).toContain('to name a recording of a video after the window in front');
    expect(html).toContain(
      'to read who a Teams call shows as speaking and to open and close its People panel.',
    );
    expect(html).not.toContain('only to paste');
  });

  test('allowed: no Allow button', () => {
    const html = dictation({ supported: true, accessibility: 'allowed' });
    expect(html).toContain('Accessibility is allowed for Anotaçaí.');
    expect(html).not.toContain('Allow...');
    expect(html).toContain('>Test paste</button>');
  });

  test('a test that waits disables the button and says to click a field; each result says what happened', () => {
    const waiting = dictation({ supported: true, accessibility: 'allowed' }, 'waiting');
    expect(waiting).toMatch(/<button type="button" disabled="">Test paste<\/button>/);
    expect(waiting).toContain(PASTE_TEXT.waiting);
    for (const result of ['pasted', 'not-trusted', 'secure-input', 'failed'] as const)
      expect(dictation({ supported: true, accessibility: 'allowed' }, result)).toContain(
        PASTE_TEXT[result].replaceAll('"', '&quot;'),
      );
    expect(PASTE_TEXT['not-trusted']).toContain('on the clipboard');
    expect(PASTE_TEXT['secure-input']).toContain('on the clipboard');
  });

  test('on another system it says dictation comes later, with no buttons', () => {
    const html = dictation({ supported: false, accessibility: 'unknown' });
    expect(html).toContain('Dictation comes later on this system.');
    expect(html).not.toContain('Test paste');
    expect(html).not.toContain('Allow...');
    expect(ACCESS_TEXT.unknown).toBe('Anotaçaí could not tell whether Accessibility is allowed.');
  });

  test('on Windows there is nothing to allow: the page says how the text is typed, and where it is not', () => {
    const html = dictation({ supported: true, accessibility: 'not-needed', keys: true, hold: true });
    expect(html).toContain('through the clipboard and Ctrl+V');
    expect(html).toContain('runs as administrator');
    expect(html).toContain('and talk, then let go; or tap it');
    expect(html).toContain('>Test paste<');
    expect(html).not.toContain('Accessibility');
    expect(html).not.toContain('>Allow...<');
    expect(html).not.toContain('PowerShell');
  });

  test('on Windows a key held without its release is a tap, and a script that cannot run is said', () => {
    const tap = dictation({ supported: true, accessibility: 'not-needed', keys: true, hold: false });
    expect(tap).toContain(', talk, and tap it again');
    expect(tap).not.toContain('then let go');
    expect(tap).toContain('Holding the key to talk is off');
    const none = dictation({ supported: true, accessibility: 'not-needed', keys: false, hold: false });
    expect(none).toContain(
      'Windows PowerShell, which Anotaçaí uses to hold the key and to type, could not be run',
    );
    expect(none).not.toContain('Holding the key to talk is off');
  });

  test('a test paste on Windows says when the window in front refuses, and when nothing can run', () => {
    const view = { supported: true, accessibility: 'not-needed', keys: true, hold: true } as const;
    expect(dictation(view, 'elevated')).toContain(
      'runs as administrator, where Windows lets no other app type',
    );
    expect(dictation(view, 'no-keys')).toContain('Windows PowerShell could not be run on this computer');
  });
});
