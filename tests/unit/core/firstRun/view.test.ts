import { describe, expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../../src/core/calendar/accounts.ts';
import type { CalendarView } from '../../../../src/core/calendar/view.ts';
import {
  calendarStep,
  chosenFolder,
  meetingsFolderOf,
  microphoneStep,
} from '../../../../src/core/firstRun/view.ts';
import { defaultSettings } from '../../../../src/core/settings/schema.ts';

const calendar = (over: Partial<CalendarView> = {}): CalendarView => ({
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [],
  actions: { allow: false, accounts: NO_ACCOUNTS },
  ...over,
});

const NEEDS_SIGN_IN = {
  ...NO_ACCOUNTS,
  graph: {
    connect: true,
    own: false,
    full: false,
    list: [{ id: 'main', name: 'ana@example.com', calendarId: 'graph', state: 'needs-auth' as const }],
  },
};

describe('calendarStep', () => {
  test('a click is offered when the calendar of the Mac can be allowed', () => {
    expect(calendarStep(calendar({ actions: { allow: true, accounts: NO_ACCOUNTS } }))).toBe('allow');
  });

  test('a sign-in is offered when Outlook needs one', () => {
    expect(calendarStep(calendar({ actions: { allow: false, accounts: NEEDS_SIGN_IN } }))).toBe('sign-in');
  });

  test('a calendar that answers is connected', () => {
    const providers = [{ id: 'eventkit' as const, state: 'ok' as const, attendeesKnown: true }];
    expect(calendarStep(calendar({ providers }))).toBe('connected');
  });

  test('anything else is for the settings, later', () => {
    const providers = [{ id: 'eventkit' as const, state: 'error' as const, attendeesKnown: true }];
    expect(calendarStep(calendar({ providers }))).toBe('settings');
    expect(calendarStep(calendar())).toBe('settings');
  });
});

describe('microphoneStep', () => {
  test.each([
    ['not-determined', 'darwin', 'ask'],
    ['granted', 'darwin', 'granted'],
    ['denied', 'darwin', 'denied'],
    ['restricted', 'darwin', 'denied'],
    ['unknown', 'darwin', 'unknown'],
    // Windows has no prompt an app can show; the system settings decide.
    ['not-determined', 'win32', 'unknown'],
    ['granted', 'win32', 'granted'],
    ['denied', 'win32', 'denied'],
    ['something new', 'darwin', 'unknown'],
  ])('%s on %s is %s', (status, platform, step) => {
    expect(microphoneStep(status, platform)).toBe(step);
  });
});

describe('the folder for notes', () => {
  test('the default folder until the owner chooses one', () => {
    expect(meetingsFolderOf(defaultSettings(), 'darwin', '/Users/ana')).toBe('/Users/ana/notes/meetings');
    expect(meetingsFolderOf(defaultSettings(), 'win32', 'C:\\Users\\ana')).toBe(
      'C:\\Users\\ana\\Anotacai\\meetings',
    );
    const chosen = { ...defaultSettings(), meetingsFolder: '/Volumes/notes/meetings' };
    expect(meetingsFolderOf(chosen, 'darwin', '/Users/ana')).toBe('/Volumes/notes/meetings');
  });

  test('one folder that was chosen is the change; a cancel or anything else is none', () => {
    expect(chosenFolder({ canceled: false, filePaths: ['/Users/ana/Notes'] })).toEqual({
      meetingsFolder: '/Users/ana/Notes',
    });
    expect(chosenFolder({ canceled: true, filePaths: ['/Users/ana/Notes'] })).toBeUndefined();
    expect(chosenFolder({ canceled: false, filePaths: [] })).toBeUndefined();
    expect(chosenFolder({ canceled: false, filePaths: ['/a', '/b'] })).toBeUndefined();
  });
});
