import { expect, test } from 'vitest';
import { shiftedDate } from '../../../src/main/e2e.ts';

test('the clock of the test build starts at the time given and runs on', () => {
  let real = Date.parse('2026-11-24T23:50:00Z');
  const Real = class extends Date {
    static override now = () => real;
    constructor(...args: []) {
      super(...((args.length > 0 ? args : [real]) as []));
    }
  } as DateConstructor;
  const Shifted = shiftedDate(Real, '2026-11-24T13:00:00Z');
  expect(new Shifted().toISOString()).toBe('2026-11-24T13:00:00.000Z');
  expect(Shifted.now()).toBe(Date.parse('2026-11-24T13:00:00Z'));
  real += 5000;
  expect(new Shifted().toISOString()).toBe('2026-11-24T13:00:05.000Z');
  // A date that is given is that date.
  expect(new Shifted('2026-01-01T00:00:00Z').toISOString()).toBe('2026-01-01T00:00:00.000Z');
  expect(Shifted.parse('2026-01-01T00:00:00Z')).toBe(Date.parse('2026-01-01T00:00:00Z'));
});

test('without a time the clock is the real one; a time that cannot be read is refused', () => {
  expect(shiftedDate(Date, undefined)).toBe(Date);
  expect(() => shiftedDate(Date, 'soon')).toThrow('ANOTACAI_E2E_NOW');
});
