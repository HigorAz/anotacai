import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Choice, choiceKey, opensUp, pointsAt } from '../../../src/renderer/shared/Choice.tsx';

const OPTIONS = [
  { value: 'a', label: 'First' },
  { value: 'b', label: 'Second' },
  { value: 'c', label: 'Third' },
];

describe('choiceKey: the keys of a choice', () => {
  const closed = { open: false, active: 0 };
  const open = (active: number) => ({ open: true, active });

  test('closed: the arrows, Enter and Space open it on the chosen one; other keys are left alone', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' '])
      expect(choiceKey(closed, key, 3, 1)).toEqual({ state: open(1), handled: true });
    for (const key of ['Tab', 'Escape', 'a'])
      expect(choiceKey(closed, key, 3, 1)).toEqual({ state: closed, handled: false });
  });

  test('open: the arrows move and stop at the ends, Home and End jump, Enter and Space pick', () => {
    expect(choiceKey(open(1), 'ArrowDown', 3, 1)).toEqual({ state: open(2), handled: true });
    expect(choiceKey(open(2), 'ArrowDown', 3, 1)).toEqual({ state: open(2), handled: true });
    expect(choiceKey(open(1), 'ArrowUp', 3, 1)).toEqual({ state: open(0), handled: true });
    expect(choiceKey(open(0), 'ArrowUp', 3, 1)).toEqual({ state: open(0), handled: true });
    expect(choiceKey(open(1), 'Home', 3, 1)).toEqual({ state: open(0), handled: true });
    expect(choiceKey(open(1), 'End', 3, 1)).toEqual({ state: open(2), handled: true });
    expect(choiceKey(open(2), 'Enter', 3, 1)).toEqual({
      state: { open: false, active: 2 },
      pick: 2,
      handled: true,
    });
    expect(choiceKey(open(0), ' ', 3, 1)).toEqual({
      state: { open: false, active: 0 },
      pick: 0,
      handled: true,
    });
  });

  test('open: Escape closes without a pick; Tab closes and lets the focus move', () => {
    expect(choiceKey(open(2), 'Escape', 3, 1)).toEqual({ state: { open: false, active: 2 }, handled: true });
    expect(choiceKey(open(2), 'Tab', 3, 1)).toEqual({ state: { open: false, active: 2 }, handled: false });
  });
});

describe('opensUp: where the list goes', () => {
  test('under the control, unless the window has no room for it there and has room above', () => {
    expect(opensUp({ top: 100, bottom: 124 }, 200, 600)).toBe(false);
    expect(opensUp({ top: 450, bottom: 474 }, 200, 600)).toBe(true);
    // No room either way: under it, where the list scrolls inside the window.
    expect(opensUp({ top: 150, bottom: 174 }, 500, 600)).toBe(false);
  });
});

test('closed, it is one button that names the choice, with no list and no native select', () => {
  const html = renderToStaticMarkup(<Choice name="lead" value="b" options={OPTIONS} onChange={() => {}} />);
  const button = /<button[^>]*>Second<\/button>/.exec(html)?.[0] ?? '';
  for (const attribute of ['type="button"', 'role="combobox"', 'name="lead"', 'value="b"'])
    expect(button).toContain(attribute);
  expect(html).toContain('aria-haspopup="listbox"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).not.toContain('role="listbox"');
  expect(html).not.toContain('<select');
});

// A native <select> opens its list where Chromium puts it, which was another display on a Mac with three
// (owner, 2026-11-26). Every choice in a window is a Choice.
test('no page of the app uses a native select', () => {
  const root = 'src/renderer';
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(tsx|html)$/.test(f));
  expect(files.length).toBeGreaterThan(10);
  expect(files.filter((f) => /<select\b/.test(readFileSync(join(root, f), 'utf8')))).toEqual([]);
});

describe('pointsAt: which mouse events make an option the current one', () => {
  test('a pointer that moves, by however little, in either direction', () => {
    expect(pointsAt({ movementX: 1, movementY: 0 })).toBe(true);
    expect(pointsAt({ movementX: 0, movementY: -1 })).toBe(true);
    expect(pointsAt({ movementX: -12, movementY: 7 })).toBe(true);
  });

  // The list opened under it: the page hears of the pointer though nobody moved it.
  test('not a pointer that rests where the list opens', () => {
    expect(pointsAt({ movementX: 0, movementY: 0 })).toBe(false);
  });

  test('the options take a moving pointer, and nothing from one that only came to be over them', () => {
    const source = readFileSync('src/renderer/shared/Choice.tsx', 'utf8');
    expect(source).toContain('onMouseMove');
    expect(source).not.toMatch(/onMouse(Enter|Over)/);
  });
});
