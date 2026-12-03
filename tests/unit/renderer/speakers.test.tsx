import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { CANNOT_STORE, SpeakersPage, UNREADABLE } from '../../../src/renderer/settings/speakers.tsx';
import type { SpeakersView } from '../../../src/shared/ipc.ts';

const none = () => {};
const VIEW: SpeakersView = {
  voiceMemory: false,
  remembered: 0,
  meetings: [
    {
      sessionId: 'rec-1',
      title: 'Weekly',
      start: '2026-11-24T15:00:00-03:00',
      invitees: ['Ana Souza', 'bruno@example.com'],
      labels: [
        { label: 'S1', shown: 'Speaker 1', name: 'Carla Dias' },
        { label: 'S2', shown: 'Speaker 2', suggestion: 'Ana Souza' },
        { label: 'S3', shown: 'Speaker 3' },
        { label: 'S4', shown: 'Speaker 4', name: 'Bruno Lima', byVoice: true },
      ],
    },
  ],
};
const shown = (view: SpeakersView | undefined) =>
  renderToStaticMarkup(
    <SpeakersPage
      view={view}
      onName={none}
      onVoiceMemory={none}
      onCallWindowNames={none}
      onCallWindowOpensPeople={none}
      onForget={none}
      onDownload={none}
      onPause={none}
    />,
  );

test('each voice of a meeting can take a name from the invite list or a typed one', () => {
  const html = shown(VIEW);
  expect(html).toContain('<h3>Weekly</h3>');
  expect(html).toContain(
    '<datalist id="invitees-rec-1"><option value="Ana Souza"></option><option value="bruno@example.com"></option></datalist>',
  );
  expect(html.match(/list="invitees-rec-1"/g)).toHaveLength(4);
  expect(html).toContain('name="speaker-rec-1-S1" value="Carla Dias"');
  // A suggestion of voice memory is filled in, and said to be one.
  expect(html).toContain('name="speaker-rec-1-S2" value="Ana Souza"');
  expect(html).toContain('Sounds like Ana Souza');
  expect(html).toContain('name="speaker-rec-1-S3" value=""');
});

test('a voice is called on the page what a meeting file of this version calls it: Speaker and its number', () => {
  const html = shown(VIEW);
  for (const n of [1, 2, 3])
    expect(html).toMatch(new RegExp(`<label>Speaker ${n}<input [^>]*name="speaker-rec-1-S${n}"`));
  expect(html).not.toMatch(/<label>S\d/);
  expect(html).toContain('told apart as Speaker 1, Speaker 2 and so on');
});

test('voice memory is a switch that is off, with a delete-all button', () => {
  const html = shown(VIEW);
  expect(html).toMatch(/<input type="checkbox" name="voiceMemory"\/>/);
  expect(html).toContain('Delete all voice prints');
  expect(shown({ ...VIEW, voiceMemory: true, remembered: 2 })).toMatch(/name="voiceMemory" checked=""/);
  expect(shown({ ...VIEW, voiceMemory: true, remembered: 2 })).toContain('2 voices are remembered');
});

test('with voice memory off, prints still kept are counted and can be deleted', () => {
  const html = shown({ ...VIEW, voiceMemory: false, remembered: 1 });
  expect(html).toContain('1 voice print is still kept on this computer.');
  expect(html).toContain('Delete all voice prints');
});

test('a name that was not taken says why', () => {
  const html = shown({ ...VIEW, problem: 'Type a name first.' });
  expect(html).toContain('<p class="problem" role="alert">Type a name first.</p>');
});

test('without meetings, the page says so', () => {
  expect(shown({ ...VIEW, meetings: [] })).toContain('No meeting has voices to name yet.');
  expect(shown(undefined)).toBe('');
});

const step = (state: string, done = 0, sentence?: string) =>
  ({ state, phase: 'download', done, total: 36_555_423, ...(sentence && { sentence }) }) as never;

test('while the speaker models are missing, a button downloads them, and only that', () => {
  const missing = shown({ ...VIEW, models: step('missing') });
  expect(missing).toContain('Telling the voices apart needs the speaker models (37 MB).');
  expect(missing).toContain('>Download speaker models</button>');
  const going = shown({ ...VIEW, models: step('downloading', 18_277_711) });
  expect(going).toContain('<progress max="36555423" value="18277711">');
  expect(going).toContain('>Pause</button>');
  expect(shown({ ...VIEW, models: step('paused', 5) })).toContain('>Resume</button>');
  const failed = shown({ ...VIEW, models: step('failed', 0, 'The connection was lost.') });
  expect(failed).toContain('The connection was lost.');
  expect(failed).toContain('>Try again</button>');
  expect(shown({ ...VIEW, models: step('ready') })).not.toContain('speaker models');
  expect(shown(VIEW)).not.toContain('speaker models');
});

test('a voice memory file that cannot be read is said to be kept, without a new control', () => {
  expect(shown(VIEW)).not.toContain(UNREADABLE);
  const html = shown({ ...VIEW, voiceMemory: true, remembered: 0, unreadable: true });
  expect(html).toContain(`<p>${UNREADABLE}</p>`);
  expect(html.match(/<button/g)?.length).toBe(
    shown({ ...VIEW, voiceMemory: true }).match(/<button/g)?.length,
  );
});

test('a voice that could not be stored is said, while voice memory is on, without a new control', () => {
  expect(shown({ ...VIEW, voiceMemory: true })).not.toContain(CANNOT_STORE);
  expect(shown({ ...VIEW, voiceMemory: false, cannotStore: true })).not.toContain(CANNOT_STORE);
  const html = shown({ ...VIEW, voiceMemory: true, cannotStore: true });
  expect(html).toContain(`<p>${CANNOT_STORE}</p>`);
  expect(html.match(/<button/g)?.length).toBe(
    shown({ ...VIEW, voiceMemory: true }).match(/<button/g)?.length,
  );
});

test('a name that voice memory gave is said to be one, so the owner can check it', () => {
  const html = shown(VIEW);
  expect(html).toContain('name="speaker-rec-1-S4" value="Bruno Lima"');
  expect(html).toContain('Recognised by voice. Save to confirm, or type another name.');
  // Only that one: a name the owner gave, and a suggestion, say nothing of the kind.
  expect(html.match(/Recognised by voice/g)).toHaveLength(1);
});

test('a name from the call window says where it is from, and how to make it the owner’s', () => {
  const html = shown({
    ...VIEW,
    meetings: [
      {
        ...(VIEW.meetings[0] as SpeakersView['meetings'][number]),
        labels: [
          { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byWindow: true },
          // A name the owner gave says nothing of the window.
          { label: 'S2', shown: 'Speaker 2', name: 'Bia Lima' },
          { label: 'S3', shown: 'Speaker 3' },
        ],
      },
    ],
  });
  expect(html).toContain(
    'From the call window: who Teams showed as speaking. Save to confirm, or type another name.',
  );
  expect(html.match(/From the call window/g)).toHaveLength(1);
});

test('the switch for names from the call window is there where it is offered, and says what is read', () => {
  // Not offered (another system than macOS): no card.
  expect(shown(VIEW)).not.toContain('Names from the call window');
  const on = shown({ ...VIEW, callWindowNames: true });
  expect(on).toContain('<h3>Names from the call window</h3>');
  expect(on).toMatch(/<input type="checkbox" name="callWindowNames" checked=""\/>/);
  expect(on).toContain('The words of a caption are never taken out of Teams or kept.');
  expect(on).toContain('It needs Accessibility for Anotaçaí');
  const off = shown({ ...VIEW, callWindowNames: false });
  expect(off).toMatch(/<input type="checkbox" name="callWindowNames"\/>/);
});

test('the switch that lets Anotaçaí open People itself: under the first, and of no use without it', () => {
  expect(shown(VIEW)).not.toContain('callWindowOpensPeople');
  const both = shown({ ...VIEW, callWindowNames: true, callWindowOpensPeople: true });
  expect(both).toMatch(
    /<input type="checkbox" name="callWindowOpensPeople" checked=""\/>Open People in the call for two minutes by itself/,
  );
  // What it does in Teams is said beside it: when it opens the panel, that it closes it again, and how to
  // keep the panel closed.
  expect(both).toContain('presses the People button of the');
  expect(both).toContain('half a minute into a call that is recorded');
  expect(both).toContain('presses it again two minutes later to close');
  expect(both).toContain('It presses nothing else in Teams.');
  expect(both).toContain('it stays closed for that call');
  const reads = shown({ ...VIEW, callWindowNames: true, callWindowOpensPeople: false });
  expect(reads).toMatch(/<input type="checkbox" name="callWindowOpensPeople"\/>/);
  // Reading is off: the second switch shows as off and cannot be turned, whatever is kept for it.
  const neither = shown({ ...VIEW, callWindowNames: false, callWindowOpensPeople: true });
  expect(neither).toMatch(/<input type="checkbox" disabled="" name="callWindowOpensPeople"\/>/);
  expect(neither).not.toMatch(/name="callWindowOpensPeople"[^>]*checked/);
  // A view from before this switch (absent): off.
  expect(shown({ ...VIEW, callWindowNames: true })).toMatch(
    /<input type="checkbox" name="callWindowOpensPeople"\/>/,
  );
});
