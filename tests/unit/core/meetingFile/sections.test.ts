import { expect, test } from 'vitest';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { readOwnedSection, replaceOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { EDITED, FRONT } from './samples.ts';

const crlf = (s: string) => s.replace(/\n/g, '\r\n');
const code = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof MeetingFileError) return e.code;
    throw e;
  }
  return 'no error';
};

test('replacing Transcript leaves My notes, a custom heading and a heading named "Transcript notes" byte-identical', () => {
  for (const text of [EDITED, crlf(EDITED)]) {
    const eol = text === EDITED ? '\n' : '\r\n';
    const after = replaceOwnedSection(text, 'Transcript', '[15:00:01] Me: new\n[15:00:02] Others: $& $1');
    const open = `<!-- anotacai:transcript -->${eol}`;
    const start = text.indexOf(open) + open.length;
    const end = text.indexOf('<!-- /anotacai:transcript -->');
    expect(after).toBe(
      `${text.slice(0, start)}[15:00:01] Me: new${eol}[15:00:02] Others: $& $1${eol}${text.slice(end)}`,
    );
  }
});

test('an empty body leaves the two markers on consecutive lines, and can be filled again', () => {
  const empty = replaceOwnedSection(EDITED, 'Summary', '');
  expect(empty).toContain('<!-- anotacai:summary -->\n<!-- /anotacai:summary -->');
  expect(replaceOwnedSection(empty, 'Summary', 'old summary')).toBe(EDITED);
});

const block = (name: string, body = 'x\n') =>
  `<!-- anotacai:${name} -->\n${body}<!-- /anotacai:${name} -->\n`;
const LINE = '[15:00:01] Me: a\n';
const LINE2 = '[15:00:02] Others: b\n';
const S = '<!-- anotacai:summary -->\n';
const _S = '<!-- /anotacai:summary -->\n';

test.each([
  ['no markers at all', 'text\n', 'marker-missing'],
  ['only other sections', block('transcript'), 'marker-missing'],
  ['no closing marker', `${S}x\n`, 'marker-missing'],
  ['no opening marker', `x\n${_S}`, 'marker-missing'],
  ['no closing marker, then another section', `${S}x\n${block('transcript')}`, 'marker-nested'],
  ['two whole sections', block('summary') + block('summary'), 'marker-duplicated'],
  ['two opening markers', `${S}x\n${S}x\n${_S}`, 'marker-duplicated'],
  ['two closing markers', `${S}x\n${_S}x\n${_S}`, 'marker-duplicated'],
  ['closing before opening', `${_S}x\n${S}`, 'marker-out-of-order'],
  ['another section inside', `${S}${block('transcript')}${_S}`, 'marker-nested'],
  [
    'inside another section',
    `<!-- anotacai:transcript -->\n${block('summary')}<!-- /anotacai:transcript -->\n`,
    'marker-nested',
  ],
  [
    'crossing another section',
    `${S}<!-- anotacai:transcript -->\n${_S}<!-- /anotacai:transcript -->\n`,
    'marker-nested',
  ],
  ['another section half removed', `${block('summary')}<!-- anotacai:transcript -->\n`, 'marker-missing'],
  [
    'another section duplicated',
    block('summary') + block('transcript') + block('transcript'),
    'marker-duplicated',
  ],
])('a file with a missing marker is left untouched and reported: %s', (_name, text, expected) => {
  expect(code(() => replaceOwnedSection(text, 'Summary', 'new'))).toBe(expected);
  expect(code(() => replaceOwnedSection(crlf(text), 'Summary', 'new'))).toBe(expected);
});

test('a whole section the owner removed does not block the others', () => {
  expect(replaceOwnedSection(block('transcript', LINE), 'Transcript', LINE2)).toBe(
    block('transcript', LINE2),
  );
});

test('sections the owner moved around are still found', () => {
  const text = `${block('transcript')}mine\n${block('summary')}`;
  expect(replaceOwnedSection(text, 'Summary', 'y')).toBe(
    `${block('transcript')}mine\n${block('summary', 'y\n')}`,
  );
});

test('a marker counts only when it is alone on its line, in the body', () => {
  const text = `---\nid: a\nnote: |\n  <!-- anotacai:summary -->\n---\nsee <!-- anotacai:summary --> here\u2028${S}${block('summary')}`;
  expect(replaceOwnedSection(text, 'Summary', 'y')).toBe(
    text.slice(0, -block('summary').length) + block('summary', 'y\n'),
  );
});

test.each([
  '<!-- anotacai:summary -->',
  '<!-- /anotacai:summary -->',
  '<!-- /anotacai:transcript -->\n\n<!-- anotacai:transcript -->',
  'a <!--anotacai:x--> b',
  '<!--  /  ANOTACAI:start -->',
  '&lt;!-- anotacai:summary -->',
  '&amp;lt;!-- anotacai:summary --> <!-- anotacai:summary -->',
  '&amp;amp;lt;!-- /anotacai:summary -->',
  'plain &lt; text <!-- other --> &amp;',
])('body text %j is escaped on write, read back as it was, and the file still works', (body) => {
  for (const name of ['Summary', 'Action items'] as const) {
    const once = replaceOwnedSection(EDITED, name, body);
    expect(readOwnedSection(once, name)).toBe(body);
    expect(replaceOwnedSection(once, name, body)).toBe(once);
    expect(readOwnedSection(once, 'Transcript')).toBe(readOwnedSection(EDITED, 'Transcript'));
  }
  const line = `[15:00:01] Me: ${body.replace(/\n+/g, ' ')}`;
  const spoken = replaceOwnedSection(EDITED, 'Transcript', line);
  expect(readOwnedSection(spoken, 'Transcript')).toBe(line);
  expect(replaceOwnedSection(spoken, 'Transcript', line)).toBe(spoken);
  expect(readOwnedSection(spoken, 'Summary')).toBe(readOwnedSection(EDITED, 'Summary'));
  const written = serializeMeeting(FRONT, {
    Summary: body,
    'Action items': body,
    'My notes': body,
    Transcript: line,
  });
  expect(readOwnedSection(written, 'Summary')).toBe(body);
  expect(readOwnedSection(written, 'Action items')).toBe(body);
  expect(readOwnedSection(written, 'Transcript')).toBe(line);
});

// Ruling P.
test.each([' ', '  ', '   ', '    ', '\t', '> ', '- ', '\u00A0'])('a marker after %j is text', (indent) => {
  const text = `${indent}${S}${block('summary')}`;
  expect(replaceOwnedSection(text, 'Summary', 'y')).toBe(`${indent}${S}${block('summary', 'y\n')}`);
  expect(code(() => replaceOwnedSection(`${indent}${S}x\n${_S}`, 'Summary', 'y'))).toBe('marker-missing');
});

const fenced = (text: string): string => `\`\`\`md\n${text}\`\`\`\n`;

test.each([
  ['backticks', fenced(block('summary'))],
  ['tildes', `~~~\n${block('summary')}~~~\n`],
  ['indented opening line', `   \`\`\`\n${block('summary')} \`\`\`\n`],
  ['longer opening line', `\`\`\`\`\n\`\`\`\n${block('summary')}\`\`\`\`\n`],
  ['a tilde line inside backticks', `\`\`\`\n~~~\n${block('summary')}\`\`\`\n`],
  ['a closing line with text after it', `\`\`\`\n\`\`\` x\n${block('summary')}\`\`\`\n`],
])('markers in a fenced code block are text: %s', (_name, example) => {
  for (const eol of ['\n', '\r\n']) {
    const file = (t: string) => t.replace(/\n/g, eol);
    const text = file(`${example}${block('summary')}`);
    expect(replaceOwnedSection(text, 'Summary', 'y')).toBe(file(`${example}${block('summary', 'y\n')}`));
    expect(code(() => replaceOwnedSection(file(example), 'Summary', 'y'))).toBe('marker-missing');
  }
});

test.each([
  ['a closed fence before', fenced('x\n')],
  ['a fence in a list item, closed there', '- a\n  ```js\n  x\n  ```\n'],
  ['a fence on the line of a list item, closed there', '- ```js\n  x\n  ```\n'],
  ['a fence in a numbered item', '1. a\n\n   ```\n   x\n   ```\n'],
  ['a fence in a list item that ends with the list', '- ```\n  x\n'],
  ['a fence in a quote that ends with the quote', '> ```\n> x\n'],
  ['inline code', '``` not a fence ``` here\n'],
  ['two backticks', '``\n'],
  ['an indented code line', '    ```\n'],
])('markers after %s still count', (_name, before) => {
  expect(replaceOwnedSection(`${before}${block('summary')}`, 'Summary', 'y')).toBe(
    `${before}${block('summary', 'y\n')}`,
  );
});

test('a code block that is never closed is named, with its line', () => {
  const text = EDITED.replace('notes with trailing', '```js\nnotes with trailing');
  const line = text.slice(0, text.indexOf('```js')).split('\n').length;
  for (const file of [text, crlf(text)]) {
    for (const name of ['Summary', 'Transcript'] as const) {
      let error: unknown;
      try {
        replaceOwnedSection(file, name, name === 'Summary' ? 'x' : LINE);
      } catch (e) {
        error = e;
      }
      if (name === 'Summary') expect(error).toBeUndefined();
      else {
        expect(error).toMatchObject({ code: 'open-code-block' });
        expect((error as Error).message).toMatch(new RegExp(`code block.*line ${line}\\b`));
      }
    }
  }
});

test('an open code block that hides no marker is not blamed for a missing one', () => {
  const text = `${S}x\n\`\`\`\ncode\n`;
  expect(code(() => replaceOwnedSection(text, 'Summary', 'y'))).toBe('marker-missing');
});

test('a marker in a closed code block above an open one is not hidden by the open one', () => {
  const text = `x\n${fenced(block('summary'))}\`\`\`\ncode\n`;
  expect(code(() => replaceOwnedSection(text, 'Summary', 'y'))).toBe('marker-missing');
});

test('a lone surrogate in a body is replaced once', () => {
  const once = replaceOwnedSection(EDITED, 'Summary', 'a \uD83D b');
  expect(once.isWellFormed()).toBe(true);
  expect(replaceOwnedSection(once, 'Summary', 'a \uD83D b')).toBe(once);
});

test('a closing marker that only exists in a code fence does not count', () => {
  expect(code(() => replaceOwnedSection(`${S}x\n${fenced(_S)}`, 'Summary', 'y'))).toBe('marker-missing');
});

test('a removed section is not found again in a fenced example left in My notes', () => {
  const cut = EDITED.slice(0, EDITED.indexOf('## Transcript\n')).replace(
    '## My notes\n',
    `## My notes\n${fenced(block('transcript', LINE))}`,
  );
  expect(code(() => replaceOwnedSection(cut, 'Transcript', LINE2))).toBe('marker-missing');
});

test.each([
  ['a heading', '## Decisions\n'],
  ['a plain line', 'my remark\n'],
  ['a list', '- item\n'],
  ['an indented line', ' [15:00:01] Me: a\n'],
  ['a line without a name', '[15:00:01] a\n'],
  ['a line without text', '[15:00:01] Me:\n'],
  ['an impossible time', '[00:60:01] Me: a\n'],
  ['an hour of one digit', '[5:00:01] Me: a\n'],
  ['a comment', '<!-- mine -->\n'],
  ['a fence', fenced('x\n')],
])('a Transcript that holds %s is refused', (_name, extra) => {
  for (const body of [extra, `${LINE}${extra}`, `${extra}${LINE}`, `${LINE}\n${extra}\n${LINE2}`]) {
    const text = block('summary') + block('transcript', body);
    expect(code(() => replaceOwnedSection(text, 'Transcript', LINE2))).toBe('transcript-edited');
    expect(code(() => replaceOwnedSection(crlf(text), 'Transcript', LINE2))).toBe('transcript-edited');
    // The other sections still work.
    expect(replaceOwnedSection(text, 'Summary', 'y')).toBe(
      block('summary', 'y\n') + block('transcript', body),
    );
  }
});

test('blank lines in the Transcript are not an edit', () => {
  const text = block('transcript', `\n${LINE}  \n\n${LINE2}\n`);
  expect(replaceOwnedSection(text, 'Transcript', LINE)).toBe(block('transcript', LINE));
});

test.each(['Me (possible echo)', 'Me (possible echo) (other)'])(
  'a transcript line of %s is one Anotaçaí wrote, next to lines without marks',
  (label) => {
    const line = `[15:00:01] ${label}: a: b\n`;
    for (const body of [line, `${LINE}${line}${LINE2}`, `\n${line}\n`]) {
      const text = block('summary') + block('transcript', body);
      expect(replaceOwnedSection(text, 'Transcript', LINE)).toBe(
        block('summary') + block('transcript', LINE),
      );
      expect(replaceOwnedSection(crlf(text), 'Transcript', body)).toContain(crlf(line));
    }
  },
);

test('a line with a mark but without text is an edit', () => {
  const text = block('transcript', '[15:00:01] Me (possible echo):\n');
  expect(code(() => replaceOwnedSection(text, 'Transcript', LINE))).toBe('transcript-edited');
});

test('a Transcript that the next write would refuse is not written', () => {
  expect(code(() => replaceOwnedSection(EDITED, 'Transcript', 'free text'))).toBe('transcript-format');
  expect(code(() => serializeMeeting(FRONT, { Transcript: 'free text' }))).toBe('transcript-format');
});

test.each(['```js\nx', '~~~~\nx\n~~~', 'a\n\n```'])(
  'an unclosed fence %j in a body does not hide the markers',
  (body) => {
    const once = replaceOwnedSection(EDITED, 'Summary', body);
    expect(replaceOwnedSection(once, 'Summary', 'old summary')).toBe(EDITED);
    expect(replaceOwnedSection(once, 'Summary', body)).toBe(once);
    const made = serializeMeeting(FRONT, { Summary: body, 'My notes': body });
    expect(replaceOwnedSection(made, 'Transcript', LINE)).toContain(LINE);
  },
);

test('line endings in the body follow the file', () => {
  const after = replaceOwnedSection(crlf(EDITED), 'Summary', 'a\r\nb\nc\rd\n\n');
  expect(after).toContain('\r\na\r\nb\r\nc\r\nd\r\n<!-- /');
  expect(readOwnedSection(after, 'Summary')).toBe('a\nb\nc\nd');
});
