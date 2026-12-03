import { describe, expect, test } from 'vitest';
import {
  NAME_SIZE,
  nameBounds,
  nameStamp,
  RECENT_MAX,
  recentManual,
  renameProblem,
} from '../../../../src/core/display/namePrompt.ts';
import type { MeetingFront } from '../../../../src/shared/types.ts';

const front = (id: string, start: string, over: Partial<MeetingFront> = {}) => ({
  id,
  title: `Title ${id}`,
  start,
  source: 'adhoc' as const,
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'off' as const,
  path: `/m/${id}.md`,
  ...over,
});
const NOW = new Date('2026-11-26T19:00:00Z');

test('the stamp is the date and time in front of the file name', () => {
  expect(nameStamp('2026-11-26T15:56:32-03:00')).toBe('2026-11-26 1556');
  expect(nameStamp('not a time')).toBe('');
});

describe('recentManual: what the popover offers to rename', () => {
  test('manual recordings of the last 7 days, newest first, at most five; never a meeting or an import', () => {
    const meetings = [
      front('old', '2026-11-18T10:00:00-03:00'),
      front('meeting', '2026-11-26T10:00:00-03:00', { source: 'calendar' }),
      front('import', '2026-11-26T11:00:00-03:00', { source: 'import' }),
      ...['20', '21', '22', '23', '24', '25'].map((d) => front(`d${d}`, `2026-11-${d}T09:00:00-03:00`)),
      front('future', '2026-11-27T09:00:00-03:00'),
    ];
    const recent = recentManual({ meetings, skipped: [] }, NOW);
    expect(recent.map((r) => r.id)).toEqual(['d25', 'd24', 'd23', 'd22', 'd21']);
    expect(recent).toHaveLength(RECENT_MAX);
    expect(recent[0]).toEqual({
      id: 'd25',
      title: 'Title d25',
      stamp: '2026-11-25 0900',
      start: '2026-11-25T09:00:00-03:00',
    });
  });
});

test('a problem says why without a path or a title', () => {
  expect(renameProblem({ ok: true, path: '/m/a.md', changed: true })).toBeUndefined();
  for (const code of ['invalid-field', 'not-manual', 'locked', 'not-found', 'io'] as const) {
    const text = renameProblem({
      ok: false,
      code,
      warning: 'in /m/secret name.md',
      path: '/m/secret name.md',
    });
    expect(text).toBeTruthy();
    expect(text).not.toContain('/m/');
    expect(text).not.toContain('secret');
  }
});

test('the window is in the middle of the screen, a third of the way down, and never larger than it', () => {
  expect(nameBounds({ x: 0, y: 25, width: 1440, height: 875 })).toEqual({ x: 520, y: 253, ...NAME_SIZE });
  expect(nameBounds({ x: -1920, y: 0, width: 300, height: 150 })).toEqual({
    x: -1920,
    y: 0,
    width: 300,
    height: 150,
  });
});
