import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import type { CalendarView } from '../../../src/core/calendar/view.ts';
import { defaultSettings, type Settings } from '../../../src/core/settings/schema.ts';
import { SettingsPage } from '../../../src/renderer/settings/SettingsPage.tsx';
import type { AppInfo, SettingsPatch } from '../../../src/shared/ipc.ts';

// The parts of the settings that differ on Windows: the pill and the microphone detection.

const CALENDAR: CalendarView = {
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [],
  actions: { allow: false, accounts: NO_ACCOUNTS },
};

function page(
  info: AppInfo,
  settings: Settings = defaultSettings(),
  set: (p: SettingsPatch) => void = () => {},
) {
  return renderToStaticMarkup(
    <SettingsPage
      page="reminders"
      settings={settings}
      calendar={CALENDAR}
      info={info}
      folders={undefined}
      claude={undefined}
      problems={[]}
      hotkeyProblems={[]}
      onPage={() => {}}
      actions={{
        set,
        saveFeed: async () => ({ problems: [] }),
        removeFeed: () => {},
        allow: () => {},
        refresh: () => {},
        preview: async () => ({ matches: [], unsure: [] }),
        list: async () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
        claude: {
          saveKey: async () => ({ keySet: false, cliFound: false }),
          removeKey: () => {},
          findCli: () => {},
          chooseCli: () => {},
        },
      }}
    />,
  );
}

const MAC = { version: '1', commit: 'c', platform: 'darwin' };
const PC = { version: '1', commit: 'c', platform: 'win32' };
const pillBox = (html: string) => /<input type="checkbox" name="pill"( checked="")?\/>/.exec(html);

test('the pill switch is off by default on macOS and on by default on Windows', () => {
  expect(pillBox(page(MAC))?.[1]).toBeUndefined();
  expect(pillBox(page(PC))?.[1]).toBe(' checked=""');
});

test('the switch shows what the owner chose', () => {
  expect(pillBox(page(MAC, { ...defaultSettings(), pill: true }))?.[1]).toBe(' checked=""');
  expect(pillBox(page(PC, { ...defaultSettings(), pill: false }))?.[1]).toBeUndefined();
});

const OFF_TEXT =
  'Anotaçaí cannot read which apps use the microphone, so it does not offer to record calls by itself. Reminders and starting a recording by hand work as before.';

test('on Windows the settings say when the microphone detection is off, and that reminders still work', () => {
  const html = page({ ...PC, micWatch: 'off' });
  expect(html).toContain(OFF_TEXT);
  expect(html).toMatch(/role="status"/);
  expect(page({ ...PC, micWatch: 'on' })).toContain(
    'Anotaçaí offers to record when another app starts using the microphone.',
  );
  expect(page({ ...PC, micWatch: 'on' })).not.toContain(OFF_TEXT);
});

test('macOS, and Windows before the first read, say nothing of it', () => {
  expect(page({ ...MAC, micWatch: 'off' })).not.toContain('microphone');
  expect(page(PC)).not.toContain('microphone');
});
