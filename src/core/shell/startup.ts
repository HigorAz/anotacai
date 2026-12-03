const DEADLINE = 10_000;
const SETTLE = 100;

/**
 * Without a tray there is nothing to see and nothing to quit, so a start that fails says so and ends.
 * Quitting waits until Electron is ready and then for a later turn of the event loop. Quitting in the turn in which it
 * became ready ended in 0xC0000005 instead of code 1 on Windows. After 10 s it quits whatever Electron does.
 */
export function reportStartFailure(
  error: unknown,
  deps: {
    /** Returns when the owner has closed the box. */
    showError: (title: string, message: string) => void;
    settled: () => Promise<unknown>;
    later: (fn: () => void, ms: number) => void;
    exit: (code: number) => void;
  },
): void {
  try {
    deps.showError('Anotaçaí could not start', error instanceof Error ? error.message : String(error));
  } catch {
    // Quitting matters more than the box.
  }
  let done = false;
  const quit = () => {
    if (done) return;
    deps.exit(1);
    done = true;
  };
  deps.later(quit, DEADLINE);
  const soon = () => deps.later(quit, SETTLE);
  try {
    deps.settled().then(soon, soon);
  } catch {
    soon();
  }
}
