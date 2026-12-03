import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { type Ask, askView } from '../../../src/core/display/ask.ts';
import { AskCard, secondsLeft } from '../../../src/renderer/ask/AskCard.tsx';

const shown = (ask: Ask) => renderToStaticMarkup(<AskCard view={askView(ask, 1)} onPress={() => {}} />);
const buttons = (html: string) =>
  [...html.matchAll(/<button type="button" class="([^"]*)" data-ask="([^"]*)">([^<]*)<\/button>/g)].map((m) =>
    m.slice(1),
  );

test('a call with no meeting: the question as a label, and two answers', () => {
  const html = shown({ kind: 'record', gongOnCall: false, language: 'pt' });
  expect(html).toContain('<h1>Record this call?</h1>');
  expect(html).toContain('<p class="title">Your microphone is on</p>');
  expect(html).not.toContain('class="note"');
  expect(buttons(html)).toEqual([
    ['rec', 'record', 'Record'],
    ['quiet', 'skip', 'Not this one'],
  ]);
});

test('a meeting: its title as the headline, Gong said, and the switch as a quiet link under the buttons', () => {
  const html = shown({
    kind: 'record',
    event: { id: 'e1', title: 'Design <review>' },
    gongOnCall: true,
    language: 'pt',
  });
  expect(html).toContain('<p class="title">Design &lt;review&gt;</p>');
  expect(html).toContain('<p class="note">Gong is on this call</p>');
  expect(buttons(html)).toEqual([
    ['rec', 'record', 'Record'],
    ['quiet', 'skip', 'Not this one'],
    ['link', 'never', 'Never record this meeting'],
  ]);
  // The link comes after the row of buttons, not inside it.
  expect(html.indexOf('data-ask="never"')).toBeGreaterThan(html.indexOf('</div>'));
});

test('the record offer shows its main language last, under the buttons and the switch, as a choice of three', () => {
  const html = shown({
    kind: 'record',
    event: { id: 'e1', title: 'Design review' },
    gongOnCall: false,
    language: 'en',
  });
  expect(html).toMatch(/<label class="language">Language<span class="choice">/);
  expect(html).toMatch(/role="combobox" value="en"[^>]* name="language">English<\/button>/);
  // Its list opens over the question: it is the last thing of the window.
  expect(html.indexOf('class="language"')).toBeGreaterThan(html.indexOf('data-ask="never"'));
  // The end of a call has none.
  expect(shown({ kind: 'call-ended', stopInSec: 30 })).not.toContain('class="language"');
});

test('recording is never a typed dot: the style sheet draws it on the button', () => {
  expect(shown({ kind: 'record', gongOnCall: false, language: 'pt' })).not.toMatch(/[●⏺🔴]/u);
});

test('the end of a call: the seconds after the title, Keep recording filled and first, Stop now quiet', () => {
  const html = shown({ kind: 'call-ended', stopInSec: 30 });
  expect(html).toContain('<h1>The call seems to be over</h1>');
  expect(html).toMatch(/<p class="title">Recording stops in\s*<span class="countdown">30 s<\/span><\/p>/);
  expect(buttons(html)).toEqual([
    ['go', 'keep', 'Keep recording'],
    ['quiet', 'stop', 'Stop now'],
  ]);
});

test('the seconds left of a countdown, from when the page got it', () => {
  expect(secondsLeft(30, 0)).toBe(30);
  expect(secondsLeft(30, 999)).toBe(30);
  expect(secondsLeft(30, 1000)).toBe(29);
  expect(secondsLeft(30, 29_999)).toBe(1);
  expect(secondsLeft(30, 30_000)).toBe(0);
  expect(secondsLeft(30, 90_000)).toBe(0);
  // A clock that went back shows the whole time, not more.
  expect(secondsLeft(30, -5000)).toBe(30);
});

test('nobody has spoken: the time as the label, the question as the headline, no countdown', () => {
  const html = shown({ kind: 'silence', forSec: 120 });
  expect(html).toContain('<h1>Nobody has spoken for 2 minutes</h1>');
  expect(html).toContain('<p class="title">Stop recording?</p>');
  expect(html).not.toContain('countdown');
  expect(buttons(html)).toEqual([
    ['go', 'keep', 'Keep recording'],
    ['quiet', 'stop', 'Stop recording'],
  ]);
});
