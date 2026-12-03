import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Strip } from '../../../src/renderer/dictation/Strip.tsx';

const html = (view: Parameters<typeof Strip>[0]['view']) => renderToStaticMarkup(<Strip view={view} />);

test('before the first word it says that it listens', () => {
  expect(html({ state: 'listening', done: '', open: '' })).toBe(
    '<div class="strip" role="status" aria-live="off"><span class="dot">●</span><div class="words"><p><span class="hint">Listening...</span></p></div></div>',
  );
});

test('the phrases that are done, then what the open one says so far, told apart', () => {
  expect(html({ state: 'listening', done: 'Bom dia, pessoal.', open: 'Vamos com' })).toContain(
    '<p><span class="done">Bom dia, pessoal.</span> <span class="open">Vamos com</span></p>',
  );
  expect(html({ state: 'listening', done: '', open: 'Bom d' })).toContain(
    '<p><span class="open">Bom d</span></p>',
  );
  expect(html({ state: 'listening', done: 'Bom dia.', open: '' })).toContain(
    '<p><span class="done">Bom dia.</span></p>',
  );
});

test('once the key is let go it is marked as typing, with the words still on it, or says so when there are none', () => {
  const typing = html({ state: 'typing', done: 'Bom dia.', open: '' });
  expect(typing).toContain('class="strip typing"');
  expect(typing).toContain('<span class="done">Bom dia.</span>');
  expect(html({ state: 'typing', done: '', open: '' })).toContain('<span class="hint">Typing...</span>');
});

test('what was said is text, never markup', () => {
  expect(html({ state: 'listening', done: '<b>x</b>', open: '<i>' })).toContain(
    '<span class="done">&lt;b&gt;x&lt;/b&gt;</span> <span class="open">&lt;i&gt;</span>',
  );
});
