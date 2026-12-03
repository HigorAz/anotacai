/** Answers true at most once per interval. `now` is in milliseconds, on any clock that does not go back. */
export function throttle(intervalMs: number): (now: number) => boolean {
  let last = Number.NEGATIVE_INFINITY;
  return (now) => {
    if (now - last < intervalMs) return false;
    last = now;
    return true;
  };
}
