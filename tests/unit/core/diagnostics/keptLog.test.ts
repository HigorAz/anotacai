import { expect, test } from 'vitest';
import {
  createKeptLog,
  KEPT_LINE_MAX,
  KEPT_LOG_KEEP,
  KEPT_LOG_LOOK_EVERY,
  KEPT_LOG_MAX,
  keptLine,
  trimmedLog,
} from '../../../../src/core/diagnostics/keptLog.ts';

const AT = Date.parse('2026-12-02T15:00:00.250Z');

test('a line is the time and the text, on one line and no longer than a line may be', () => {
  expect(keptLine(AT, 'live: rested at 2404,-506 560x1082')).toBe(
    '2026-12-02T15:00:00.250Z live: rested at 2404,-506 560x1082\n',
  );
  // What would start a line of its own, or hide in one, is a space.
  expect(keptLine(AT, ' a\nb\r\n\tc\u0000 ')).toBe('2026-12-02T15:00:00.250Z a b c\n');
  const long = keptLine(AT, 'x'.repeat(KEPT_LINE_MAX + 50));
  expect(long).toBe(`2026-12-02T15:00:00.250Z ${'x'.repeat(KEPT_LINE_MAX)}\n`);
});

test('the file is left alone until it is too long, and then cut back to its newest whole lines', () => {
  const line = (n: number) => `${String(n).padStart(6, '0')} live: resize 1,2 3x4\n`;
  const short = Array.from({ length: 10 }, (_, i) => line(i)).join('');
  expect(trimmedLog(short)).toBeUndefined();
  expect(trimmedLog('x'.repeat(KEPT_LOG_MAX))).toBeUndefined();

  const many = Array.from({ length: 12_000 }, (_, i) => line(i)).join('');
  expect(many.length).toBeGreaterThan(KEPT_LOG_MAX);
  const cut = trimmedLog(many) ?? '';
  expect(cut.length).toBeLessThanOrEqual(KEPT_LOG_KEEP);
  expect(cut.length).toBeGreaterThan(KEPT_LOG_KEEP - line(0).length);
  // Whole lines, the newest, in their order: the first is no end of a line that was cut.
  const lines = cut.split('\n').filter(Boolean);
  expect(lines.at(-1)).toBe(line(11_999).trim());
  expect(lines[0]).toMatch(/^\d{6} live: resize 1,2 3x4$/);
  expect(many.endsWith(cut)).toBe(true);
  // One line longer than everything that is kept: nothing whole is left of it.
  expect(trimmedLog('y'.repeat(KEPT_LOG_MAX + 1))).toBe('');
  expect(trimmedLog(`abc\ndef\nghi\n`, 8, 6)).toBe('ghi\n');
});

function disk(start = '') {
  const d = {
    text: start,
    reads: 0,
    fail: false,
    append(_file: string, text: string) {
      if (d.fail) throw new Error('full');
      d.text += text;
    },
    read(_file: string) {
      d.reads++;
      if (d.fail) throw new Error('gone');
      return d.text;
    },
    write(_file: string, text: string) {
      d.text = text;
    },
  };
  return d;
}

test('lines are added with their time; the file is looked at first and then every so many lines, and cut back', () => {
  const d = disk(`${'old line\n'.repeat(KEPT_LOG_MAX / 9 + 10)}`);
  expect(d.text.length).toBeGreaterThan(KEPT_LOG_MAX);
  let now = AT;
  const log = createKeptLog({ file: 'diagnostics.log', disk: d, now: () => now });
  log.add('live: resize 1,2 3x4');
  // Cut back before the first line went in.
  expect(d.reads).toBe(1);
  expect(d.text.length).toBeLessThanOrEqual(KEPT_LOG_KEEP + 60);
  expect(d.text.endsWith('old line\n2026-12-02T15:00:00.250Z live: resize 1,2 3x4\n')).toBe(true);
  for (let i = 1; i < KEPT_LOG_LOOK_EVERY; i++) {
    now += 16;
    log.add(`live: resize 1,2 3x${4 + i}`);
  }
  expect(d.reads).toBe(1);
  log.add('live: rested at 1,2 3x9');
  expect(d.reads).toBe(2);
  expect(d.text.endsWith(' live: rested at 1,2 3x9\n')).toBe(true);
});

test('a disk that fails costs the line and nothing else', () => {
  const d = disk();
  const log = createKeptLog({ file: 'diagnostics.log', disk: d, now: () => AT });
  d.fail = true;
  expect(() => log.add('live: resize 1,2 3x4')).not.toThrow();
  d.fail = false;
  log.add('live: resize 1,2 3x5');
  expect(d.text).toBe('2026-12-02T15:00:00.250Z live: resize 1,2 3x5\n');
});
