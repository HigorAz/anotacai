import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { LiveLine, LiveView } from '../../../src/core/liveLines.ts';
import type { NotesView } from '../../../src/core/meetingFile/notes.ts';
import type { CorrectionRefusal } from '../../../src/core/transcript/correction.ts';
import {
  CorrectPanel,
  type SelectionLike,
  sameSelected,
  selectionIn,
} from '../../../src/renderer/live/correct.tsx';
import { Live } from '../../../src/renderer/live/Live.tsx';
import { correctHint, correctionRefusalText, liveModel } from '../../../src/renderer/live/model.ts';

const LINES: LiveLine[] = [
  { time: '00:00:10', who: 'Others', me: false, echo: false, text: 'we can start the meeting now' },
];
const notes = (over: Partial<NotesView> = {}): NotesView => ({
  text: '',
  revision: 1,
  phase: 'live',
  saved: 'saved',
  ...over,
});

describe('a word corrected in the live window', () => {
  test('offered while the transcript can still be written again, and only then', () => {
    expect(liveModel({ ...notes(), correct: true }, LINES).correct).toBe(true);
    expect(liveModel(notes(), LINES).correct).toBe(false);
    expect(liveModel({ ...notes(), correct: true, held: true }, LINES).correct).toBe(false);
    expect(liveModel({ ...notes({ phase: 'over' }), correct: true } as LiveView, LINES).correct).toBe(false);
    expect(liveModel({ phase: 'none' }, []).correct).toBe(false);
  });

  test('the words of a line are apart from its time and its speaker, and no control shows before a selection', () => {
    const html = renderToStaticMarkup(
      <Live
        model={liveModel({ ...notes(), correct: true }, LINES)}
        text=""
        onType={() => {}}
        onCorrect={async () => ({ ok: true })}
      />,
    );
    expect(html).toContain(
      '<span class="time">00:00:10</span> <span class="who">Others</span> <span class="said">we can start the meeting now</span>',
    );
    expect(html).not.toContain('Correct this word');
  });

  test('the panel shows what was heard, the field for the term, the terms to pick, what it does, Save and Cancel', () => {
    const html = renderToStaticMarkup(
      <CorrectPanel
        heard="meeting"
        terms={['Kickoff', 'Kubernetes']}
        onSave={async () => ({ ok: true })}
        onDone={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Correct this word"');
    expect(html).toContain('Heard as <strong>meeting</strong>');
    expect(html).toContain('name="term"');
    expect(html).toContain('maxLength="200"');
    expect(html).toContain('<button type="button">Kickoff</button>');
    expect(html).toContain('<button type="button">Kubernetes</button>');
    expect(html).toContain(
      'Every &quot;meeting&quot; heard, in this meeting and in later ones, will be written as the term you type. You can remove it in Settings, Vocabulary.',
    );
    expect(html).toContain('<button type="submit">Save</button>');
    expect(html).toContain('<button type="button">Cancel</button>');
    // Typed in another case: named as the list writes it, which is what will be written.
    expect(correctHint('meeting', 'kickoff', ['Ana Souza', 'Kickoff'])).toBe(
      'Every "meeting" heard, in this meeting and in later ones, will be written "Kickoff". You can remove it in Settings, Vocabulary.',
    );
    expect(correctHint('meeting', ' Kickoff ')).toBe(
      'Every "meeting" heard, in this meeting and in later ones, will be written "Kickoff". You can remove it in Settings, Vocabulary.',
    );
  });

  test('a panel open when the recording stops says so, and Save cannot be pressed', () => {
    const html = renderToStaticMarkup(
      <CorrectPanel heard="meeting" terms={[]} onSave={async () => ({ ok: true })} onDone={() => {}} over />,
    );
    expect(html).toContain(correctionRefusalText('over'));
    expect(html).toContain('<button type="submit" disabled="">Save</button>');
  });

  // The page's own nodes, as far as the reading of a selection goes: a line, its words, and a text node in them.
  function line(text: string) {
    const li = { closest: (s: string) => (s === 'li' ? li : null), contains: () => true };
    const said = {
      closest: (s: string) => (s === '.said' ? said : s === 'li' ? li : null),
      contains: () => true,
    };
    const who = { closest: (s: string) => (s === 'li' ? li : null), contains: () => true };
    const node = { parentElement: said, data: text };
    return { li, said, who, node };
  }
  const pane = { closest: () => null, contains: () => true };
  const selecting = (anchor: unknown, focus: unknown, text: () => string): SelectionLike =>
    ({
      rangeCount: 1,
      isCollapsed: false,
      anchorNode: anchor,
      focusNode: focus,
      toString: text,
    }) as SelectionLike;

  test('a selection inside the words of one line is offered; one that reaches the name or another line is not', () => {
    const a = line('we can start the meeting now');
    const b = line('ok');
    expect(
      selectionIn(
        pane,
        selecting(a.node, a.node, () => 'meeting'),
      ),
    ).toEqual({ heard: 'meeting', line: a.li });
    expect(
      selectionIn(
        pane,
        selecting(a.who, a.node, () => 'Others: we'),
      ),
    ).toBeUndefined();
    expect(
      selectionIn(
        pane,
        selecting(a.node, b.node, () => 'now\nok'),
      ),
    ).toBeUndefined();
    expect(selectionIn(pane, { ...selecting(a.node, a.node, () => ''), isCollapsed: true })).toBeUndefined();
    expect(selectionIn(pane, null)).toBeUndefined();
  });

  test('a line rendered again under an open selection: what is offered is what is selected now, never what was', () => {
    const a = line('we can start the meeting now');
    let selected = 'meeting';
    const selection = selecting(a.node, a.node, () => selected);
    const shown = selectionIn(pane, selection);
    expect(shown?.heard).toBe('meeting');
    // The line grew under it: the same range now holds other text.
    selected = 'meetin';
    const now = selectionIn(pane, selection);
    expect(now?.heard).toBe('meetin');
    expect(sameSelected(shown, now)).toBe(false);
    // Collapsed by the new text: nothing is offered.
    expect(sameSelected(shown, selectionIn(pane, { ...selection, isCollapsed: true }))).toBe(false);
    expect(sameSelected(shown, selectionIn(pane, selection))).toBe(false);
    selected = 'meeting';
    expect(sameSelected(shown, selectionIn(pane, selection))).toBe(true);
  });

  test('every refusal is told in a sentence, with the term that has the text already', () => {
    const codes: CorrectionRefusal[] = [
      'empty',
      'too-short',
      'too-long',
      'not-text',
      'no-term',
      'term-too-long',
      'nothing',
      'other-term',
      'a-term',
      'a-mishearing',
      'listed',
      'mishearings-full',
      'vocabulary-full',
      'vocabulary-too-large',
      'not-found',
      'unreadable',
      'settings-unreadable',
      'over',
      'changed',
      'not-saved',
    ];
    for (const code of codes) expect(correctionRefusalText(code, 'Ana Souza')).toMatch(/^[A-Z].*\.$/);
    expect(correctionRefusalText('other-term', 'Ana Souza')).toBe(
      'This is already heard as Ana Souza. To change that, remove it from Ana Souza in Settings, Vocabulary first.',
    );
    expect(correctionRefusalText('a-term', 'Kubernetes')).toBe(
      'This is the term Kubernetes of the vocabulary. To change it, use Settings, Vocabulary.',
    );
    expect(correctionRefusalText('nothing')).toBe('The term is what was heard: nothing would change.');
    expect(correctionRefusalText('a-mishearing', 'LMS')).toBe(
      'That term is a mishearing of LMS in the vocabulary, so it would be written as LMS. Change LMS in Settings, Vocabulary first.',
    );
    expect(correctionRefusalText('settings-unreadable')).toContain('nothing was changed');
    expect(correctionRefusalText('not-found')).toContain('as it was heard');
  });
});
