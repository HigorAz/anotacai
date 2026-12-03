import { z } from 'zod';
import type { Rect } from './placement.ts';

// What is remembered of the live window (liveBounds.ts): the text of its state file in the app's data. Read
// as strictly as anything else that comes from a file: whole numbers within what a screen can be, nothing more.

const whole = z.number().int().min(-100_000).max(100_000);
const STATE = z.object({
  live: z.object({ x: whole, y: whole, width: whole.min(1), height: whole.min(1) }).strict(),
});

/** The remembered bounds of a state file's text; nothing when it cannot be read as one. */
export function parseLiveState(text: string): Rect | undefined {
  try {
    const state = STATE.safeParse(JSON.parse(text));
    return state.success ? state.data.live : undefined;
  } catch {
    return undefined;
  }
}

/** The text of the state file for these bounds: whole numbers only. */
export function liveStateText(bounds: Rect): string {
  const r = (n: number) => Math.round(n);
  return `${JSON.stringify({ live: { x: r(bounds.x), y: r(bounds.y), width: r(bounds.width), height: r(bounds.height) } })}\n`;
}
