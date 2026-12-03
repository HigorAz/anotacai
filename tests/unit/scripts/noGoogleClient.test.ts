import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';

// The client of Google that a build carries is given by whoever builds and is never in the repository
// (scripts/lib/googleClient.ts). What git tracks holds no secret of a Google client, and no client id but the
// made-up ones of the tests, whose project number is 123456789012.

function tracked(pattern: string): string[] {
  try {
    const out = execFileSync('git', ['grep', '-I', '-n', '-E', pattern, '--', '.'], { encoding: 'utf8' });
    return out.split('\n').filter((line) => line !== '');
  } catch (error) {
    // git grep ends with 1 when nothing matches.
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

test('no secret of a Google client is tracked', () => {
  // As Google writes one. Split here, so that this file is not a hit itself.
  const hits = tracked(`${'GOC'}${'SPX'}-[A-Za-z0-9_-]{10,}`);
  expect(hits.map((line) => line.split(':').slice(0, 2).join(':'))).toEqual([]);
});

test('no client id of Google is tracked but the made-up ones of the tests', () => {
  const hits = tracked('[0-9]{6,20}-[a-z0-9]{8,64}\\.apps\\.googleusercontent\\.com');
  const real = hits.filter((line) => !/123456789012-[a-z0-9]+\.apps\.googleusercontent\.com/.test(line));
  expect(real.map((line) => line.split(':').slice(0, 2).join(':'))).toEqual([]);
});
