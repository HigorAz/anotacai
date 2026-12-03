import { expect, test } from 'vitest';
import { PIECES, piecesOf } from '../../../src/core/stt/pieces.ts';

const R = 16_000;
const seconds = (samples: number) => piecesOf(samples).map((p) => [p.from / R, p.to / R]);

test('a phrase is cut in equal pieces of about three seconds, with nothing left out and nothing twice', () => {
  expect(PIECES.sec).toBe(3);
  expect(seconds(9 * R)).toEqual([
    [0, 3],
    [3, 6],
    [6, 9],
  ]);
  expect(seconds(4 * R)).toEqual([[0, 4]]);
  expect(seconds(4.5 * R)).toEqual([
    [0, 2.25],
    [2.25, 4.5],
  ]);
  expect(piecesOf(25 * R)).toHaveLength(8);
  for (const n of [R, 7 * R + 1, 10 * R, 25 * R - 3]) {
    const pieces = piecesOf(n);
    expect(pieces[0]?.from).toBe(0);
    expect(pieces.at(-1)?.to).toBe(n);
    pieces.forEach((p, i) => {
      expect(Number.isInteger(p.from) && Number.isInteger(p.to)).toBe(true);
      if (i > 0) expect(p.from).toBe(pieces[i - 1]?.to);
    });
  }
});

test('a phrase too short for a print has no piece, and one just long enough has one', () => {
  expect(PIECES.leastSec).toBe(0.5);
  expect(piecesOf(0.5 * R - 1)).toEqual([]);
  expect(piecesOf(0.5 * R)).toEqual([{ from: 0, to: 0.5 * R }]);
  expect(piecesOf(0)).toEqual([]);
  expect(piecesOf(Number.NaN)).toEqual([]);
});

test('no phrase has more pieces than the most, however long it is said to be', () => {
  expect(piecesOf(3600 * R)).toHaveLength(PIECES.most);
  expect(piecesOf(3600 * R).at(-1)?.to).toBe(3600 * R);
});
