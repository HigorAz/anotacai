import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { LiveLine, LiveView } from '../../../src/core/liveLines.ts';
import { linesOf } from '../../../src/core/liveWindow.ts';
import { MAX_NOTES, type NotesView } from '../../../src/core/meetingFile/notes.ts';
import { defaultSettings, SettingsSchema } from '../../../src/core/settings/schema.ts';
import { Live } from '../../../src/renderer/live/Live.tsx';
import { imageRefusalText, liveModel } from '../../../src/renderer/live/model.ts';
import type { Phrase } from '../../../src/shared/types.ts';

const LINES: LiveLine[] = [
  { time: '00:00:01', who: 'Me', me: true, echo: false, text: 'bom dia' },
  { time: '00:00:10', who: 'Ana Souza', me: false, echo: false, text: 'good morning' },
  { time: '00:00:10', who: 'Me (possible echo)', me: true, echo: true, text: 'good morning' },
];
const notes = (over: Partial<NotesView> = {}): NotesView => ({
  text: 'my note',
  revision: 1,
  phase: 'live',
  saved: 'saved',
  ...over,
});
const html = (view: LiveView, lines = LINES) =>
  renderToStaticMarkup(
    <Live
      model={liveModel(view, lines)}
      text={'phase' in view && 'text' in view ? view.text : ''}
      onType={() => {}}
    />,
  );

describe('liveModel', () => {
  test('while it records: the lines as kept, notes that can be typed', () => {
    const model = liveModel(notes(), LINES);
    expect(model).toMatchObject({ readOnly: false, lines: LINES, saved: 'Saved' });
    expect(model.status).toBe('Recording. Your notes are saved into My notes in the meeting file.');
    expect(liveModel(notes({ saved: 'unsaved' }), LINES).saved).toBe('Saving...');
  });

  test('after the end the window is read only and says the notes are in the file', () => {
    const model = liveModel(notes({ phase: 'over' }), LINES);
    expect(model.readOnly).toBe(true);
    expect(model.status).toBe('The recording is over. Your notes are in the meeting file, under My notes.');
  });

  test('a held session shows no transcript and says why; the notes stay', () => {
    const model = liveModel(notes({ phase: 'held' }), LINES);
    expect(model.lines).toEqual([]);
    expect(model.readOnly).toBe(true);
    expect(model.status).toBe(
      'A never-record rule holds this recording, so its transcript is not kept. Your notes stay in My notes.',
    );
  });

  test('a hold known while it records empties the transcript at once; the notes can still be typed', () => {
    const model = liveModel({ ...notes(), held: true }, LINES);
    expect(model).toMatchObject({ lines: [], readOnly: false });
    expect(model.status).toBe(
      'A never-record rule holds this recording, so its transcript is not kept. Your notes stay in My notes.',
    );
  });

  test('with no recording there is nothing to type into', () => {
    const model = liveModel({ phase: 'none' }, []);
    expect(model).toMatchObject({ readOnly: true, status: 'No recording is running.' });
  });

  test('a change in the file and a failed save are told', () => {
    expect(liveModel(notes({ notice: 'file-changed' }), []).notice).toBe(
      'My notes was changed in the file. This window shows it now.',
    );
    expect(liveModel(notes({ notice: 'both-kept' }), []).notice).toBe(
      "My notes was changed in the file while you typed here. Both are kept: the file's text first, then yours.",
    );
    expect(liveModel(notes({ saved: 'failed', failure: 'not-found' }), []).saved).toBe(
      'Not saved yet: the meeting file is not there. Your notes stay here and are tried again.',
    );
    expect(liveModel(notes({ saved: 'failed', failure: 'locked' }), []).saved).toBe(
      'Not saved yet: the meeting file could not be written. Your notes stay here and are tried again.',
    );
  });
});

describe('Live', () => {
  test('phrases in order, Me and Others told apart, the echo marked as in the file', () => {
    const shown = html(notes());
    const at = (s: string) => shown.indexOf(s);
    expect(at('bom dia')).toBeGreaterThan(-1);
    expect(at('bom dia')).toBeLessThan(at('Ana Souza'));
    expect(at('Ana Souza')).toBeLessThan(at('Me (possible echo)'));
    expect(shown.match(/class="line me"/g)).toHaveLength(1);
    expect(shown.match(/class="line me echo"/g)).toHaveLength(1);
    expect(shown.match(/class="line others"/g)).toHaveLength(1);
    expect(shown).toMatch(new RegExp(`<textarea[^>]*maxLength="${MAX_NOTES}"`));
    expect(shown).not.toMatch(/<textarea[^>]*readOnly/);
  });

  test('the bar at the top says recording only while one runs and is kept', () => {
    const bar = (page: string) => /<p class="([^"]*)" role="status">/.exec(page)?.[1];
    expect(bar(html(notes()))).toBe('status recording');
    expect(bar(html(notes({ phase: 'over' })))).toBe('status');
    // Held by a never-record rule: something is captured but not kept, and the bar does not say recording.
    expect(bar(html(notes({ phase: 'held' })))).toBe('status');
    expect(liveModel({ phase: 'none' }, []).recording).toBe(false);
  });

  test('the lines scroll inside the Transcript panel, which opens with no Newest button', () => {
    const shown = html(notes());
    expect(shown).toMatch(
      /<section class="transcript" aria-label="Transcript"><div class="scroll" tabindex="0"><div><ol>/,
    );
    expect(shown).not.toContain('Newest');
  });

  test('read only after the end', () => {
    expect(html(notes({ phase: 'over' }))).toMatch(/<textarea[^>]*readOnly=""/);
  });

  test('the window opens on start only when the setting says so: off by default', () => {
    expect(defaultSettings().liveOnStart).toBe(false);
  });

  test('the note stamps: on by default, also for a settings file that never held the switch', () => {
    expect(defaultSettings().noteStamps).toBe(true);
    expect(SettingsSchema.parse({ liveOnStart: true }).noteStamps).toBe(true);
    expect(SettingsSchema.parse({ noteStamps: false }).noteStamps).toBe(false);
  });

  test('the window counts note stamps from the start only while the notes can be typed', () => {
    const from = '2026-11-28T15:45:00.000-03:00';
    expect(liveModel({ ...notes(), stampFrom: from }, LINES).stampFrom).toBe(from);
    expect(liveModel({ ...notes(), held: true, stampFrom: from }, LINES).stampFrom).toBe(from);
    expect(liveModel({ ...notes({ phase: 'over' }), stampFrom: from }, LINES)).not.toHaveProperty(
      'stampFrom',
    );
    expect(liveModel(notes(), LINES)).not.toHaveProperty('stampFrom');
  });
});

describe('images in the notes', () => {
  test('the pictures of the images the notes point at, each with its time, a click on each', () => {
    const shown = renderToStaticMarkup(
      <Live
        model={liveModel(notes(), [])}
        text=""
        onType={() => {}}
        images={[
          { name: '001310-1.png', time: '00:13:10', url: 'blob:file:///a' },
          { name: '001311-1.png', time: '00:13:11', url: 'blob:file:///b' },
        ]}
      />,
    );
    expect(shown).toContain('<ul class="images" aria-label="Images in the notes">');
    expect(
      shown.match(
        /<button type="button" title="Open the image" aria-label="Open the image of 00:13:1[01]">/g,
      ),
    ).toHaveLength(2);
    expect(shown).toContain('<img src="blob:file:///a" alt=""/><span class="time">00:13:10</span>');
    expect(html(notes())).not.toContain('class="images"');
  });

  test('a refusal is told in one line, in the style of the notices, and says nothing was put in', () => {
    const shown = renderToStaticMarkup(
      <Live
        model={liveModel(notes(), [])}
        text=""
        onType={() => {}}
        imageNotice={{ refused: 'folder-missing' }}
      />,
    );
    expect(shown).toContain(
      '<p class="notice image-refused" role="alert">The image was not added: the meetings folder is missing. Nothing was put into your notes.</p>',
    );
    expect(imageRefusalText('too-many-bytes')).toBe(
      'The image was not added: it is larger than 15 MB. Nothing was put into your notes.',
    );
    expect(imageRefusalText('too-many')).toContain('this meeting has 200 images, the most it can have');
    expect(imageRefusalText('too-many-pixels')).toContain('more than 50 million pixels');
    expect(imageRefusalText('no-recording')).toContain('no recording is running');
    expect(imageRefusalText('not-an-image')).toContain('the clipboard holds no image');
  });
});

describe('the main language in the live window', () => {
  test('shown and changeable while it records, by its name', () => {
    expect(liveModel({ ...notes(), language: 'pt' }, LINES).language).toBe('pt');
    const shown = html({ ...notes(), language: 'auto' });
    expect(shown).toMatch(/<label class="language">Main language<span class="choice">/);
    expect(shown).toMatch(/value="auto"[^>]*name="language">Automático<\/button>/);
    expect(shown).toContain('A change applies from now on.');
  });
  test('not once it is over, and not without one', () => {
    expect(
      liveModel({ ...notes({ phase: 'over' }), language: 'pt' } as LiveView, LINES).language,
    ).toBeUndefined();
    expect(html(notes())).not.toContain('name="language"');
  });
});

test('the list shows paragraphs as the file does: one speaker with short pauses is one line', () => {
  const phrases: Phrase[] = [
    { channel: 'me', start: 1, end: 2, text: 'the first part' },
    { channel: 'me', start: 2.5, end: 3, text: 'goes on.' },
    { channel: 'others', start: 3.2, end: 4, text: 'a reply' },
    { channel: 'others', start: 20, end: 21, text: 'later' },
  ];
  const markup = html(notes(), linesOf('2026-11-24T15:00:00-03:00', phrases, []));
  const items = [...markup.matchAll(/<li [^>]*>(.*?)<\/li>/g)].map((m) =>
    (m[1] ?? '').replace(/<[^>]+>/g, ''),
  );
  expect(items).toEqual([
    '00:00:01 Me the first part goes on.',
    '00:00:03 Others a reply',
    '00:00:20 Others later',
  ]);
});
