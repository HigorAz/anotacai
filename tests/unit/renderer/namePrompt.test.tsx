import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { NamePrompt } from '../../../src/renderer/name/NamePrompt.tsx';

const shown = (over: object = {}) =>
  renderToStaticMarkup(
    <NamePrompt
      view={{ stamp: '2026-11-26 1556', title: '', placeholder: 'Ad hoc meeting', ...over }}
      onSave={() => {}}
      onKeep={() => {}}
    />,
  );

test('the date and time it keeps, an empty field with the name it has as the hint, Save and Keep', () => {
  const html = shown();
  expect(html).toContain('Name this recording');
  expect(html).toContain('2026-11-26 1556');
  const input = /<input[^>]*>/.exec(html)?.[0] ?? '';
  for (const attribute of ['name="title"', 'value=""', 'placeholder="Ad hoc meeting"'])
    expect(input).toContain(attribute);
  expect(html).toMatch(/<button type="submit">Save<\/button>/);
  expect(html).toContain('Keep the name');
  expect(html).not.toContain('role="alert"');
});

test('from the popover the name it has is in the field; a problem is said', () => {
  const html = shown({ title: 'Call with the bank', problem: 'Another program keeps the file open.' });
  expect(html).toContain('value="Call with the bank"');
  expect(html).toContain('role="alert"');
  expect(html).toContain('Another program keeps the file open.');
});
