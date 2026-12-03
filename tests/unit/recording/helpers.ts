import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import type { SessionMeta } from '../../../src/shared/types.ts';

// These tests flush to a real disk, which a busy machine does slowly. None of them proves anything by time.
vi.setConfig({ testTimeout: 120_000 });

export function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'anotacai-rec-'));
}

export function meta(over: Partial<SessionMeta> = {}): SessionMeta {
  return {
    sessionId: '20261124-150000-a1',
    dir: '',
    startedAt: '2026-11-24T15:00:00-03:00',
    title: 'Planejamento de Integração',
    source: 'calendar',
    eventId: 'uid-1:2026-11-24T18:00:00Z',
    finished: false,
    transcribed: false,
    ...over,
  };
}

// Samples no two of which repeat within a chunk, with negative values.
export function ramp(length: number, from = 0): Int16Array {
  return Int16Array.from({ length }, (_, i) => ((from + i) % 60000) - 30000);
}

export function samplesIn(path: string, count?: number): number[] {
  const bytes = readFileSync(path);
  const n = count ?? Math.floor(bytes.length / 2);
  return Array.from({ length: n }, (_, i) => bytes.readInt16LE(i * 2));
}

// What a crash leaves behind: the manifest as it was, with other sample counts.
export function setManifestSamples(dir: string, samples: { me: number; others: number }): void {
  const path = join(dir, 'session.json');
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), samples }));
}
