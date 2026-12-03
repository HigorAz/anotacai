/**
 * One switch for the size of the randomised and repeated tests. CI minutes are short, so by default they run a
 * smaller number of seeded or repeated cases (always with fixed seeds, so a failure repeats). With
 * ANOTACAI_SEEDS set to anything, every test that was reduced runs at its full size:
 *
 *   ANOTACAI_SEEDS=1 npx vitest run
 *
 * Hand-written cases are never reduced. Only the number of generated ones is.
 */
export const FULL_SIZE = Boolean(process.env.ANOTACAI_SEEDS);

/** `full` when ANOTACAI_SEEDS is set, otherwise `small`. */
export function sized<T>(full: T, small: T): T {
  return FULL_SIZE ? full : small;
}

/**
 * For the models that ANOTACAI_SEEDS used to give a count to: a number above 1 in it is the count itself (to run
 * far more than the full size); any other value means the full size.
 */
export function seedCount(full: number, small: number): number {
  const asked = Number(process.env.ANOTACAI_SEEDS);
  if (FULL_SIZE && Number.isFinite(asked) && asked > 1) return asked;
  return sized(full, small);
}

/** 100000 as "100,000", for the titles of tests. */
export const shown = (n: number): string => n.toLocaleString('en-US');
