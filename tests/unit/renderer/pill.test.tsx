import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Pill } from '../../../src/renderer/pill/Pill.tsx';

test('the pill shows the text it is given, and nothing to click', () => {
  const html = renderToStaticMarkup(<Pill text="Standup in 12m" />);
  expect(html).toContain('Standup in 12m');
  expect(html).not.toMatch(/<button|<a /);
});

test('a recording shows as the tray line does, with its red mark', () => {
  const html = renderToStaticMarkup(<Pill text="● REC 02:10 · Standup" />);
  expect(html).toContain('class="pill recording"');
  // The line is the tray's, character for character; only its dot has an element of its own, for the colour.
  expect(html.replace(/<[^>]+>/g, '')).toBe('● REC 02:10 · Standup');
  expect(html).toContain('<span class="dot">●</span>');
  expect(renderToStaticMarkup(<Pill text="Standup in 12m" />)).toContain('class="pill"');
});
