import { expect, test } from 'vitest';
import { TOOLTIP_MAX, tooltipText } from '../../../../src/core/display/tooltip.ts';

test('a line that fits is left as it is', () => {
  expect(TOOLTIP_MAX).toBe(127);
  expect(tooltipText('Standup in 12m')).toBe('Standup in 12m');
  const fits = 'a'.repeat(127);
  expect(tooltipText(fits)).toBe(fits);
});

test('a longer one is cut to 127 UTF-16 units with an ellipsis', () => {
  const cut = tooltipText('a'.repeat(200));
  expect(cut).toBe(`${'a'.repeat(126)}…`);
  expect(cut.length).toBe(127);
});

test('the cut never splits a character a reader sees as one', () => {
  const family = '👨‍👩‍👧‍👦'; // 11 units
  const text = `${'a'.repeat(120)}${family}${'b'.repeat(20)}`;
  const cut = tooltipText(text);
  expect(cut).toBe(`${'a'.repeat(120)}…`);
  for (const n of [125, 126, 127, 128]) {
    const t = tooltipText(`${'x'.repeat(n)}é́😀${'y'.repeat(30)}`);
    expect(t.length).toBeLessThanOrEqual(127);
    expect(t.endsWith('…')).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(t)).toBe(false);
  }
});
