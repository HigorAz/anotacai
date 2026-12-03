export type Rect = { x: number; y: number; width: number; height: number };

const GAP = 4;
const MARGIN = 12;

/** Into the work area, and no larger than it. */
function inside(r: Rect, work: Rect): Rect {
  const width = Math.min(r.width, work.width);
  const height = Math.min(r.height, work.height);
  const x = Math.min(Math.max(r.x, work.x), work.x + work.width - width);
  const y = Math.min(Math.max(r.y, work.y), work.y + work.height - height);
  return { x, y, width, height };
}

/**
 * Where the popover opens: centred under an icon in a menu bar at the top, or over one in a task bar at the
 * bottom, always inside the work area of the screen. An icon whose place is not known gives the top right corner.
 */
export function popoverBounds(tray: Rect, work: Rect, size: { width: number; height: number }): Rect {
  if (tray.width === 0 && tray.height === 0)
    return inside({ x: work.x + work.width, y: work.y + GAP, ...size }, work);
  const x = Math.round(tray.x + tray.width / 2 - size.width / 2);
  const below = tray.y + tray.height / 2 < work.y + work.height / 2;
  const y = below ? tray.y + tray.height + GAP : tray.y - size.height - GAP;
  return inside({ x, y, ...size }, work);
}

const CARD = { width: 380, height: 150, row: 96 };

/** The reminder card: in the top right corner on macOS, the bottom right one elsewhere, a row taller per meeting. */
export function cardBounds(work: Rect, rows: number, platform: string): Rect {
  const height = Math.min(CARD.height + CARD.row * Math.max(0, rows - 1), work.height - 2 * MARGIN);
  const x = work.x + work.width - CARD.width - MARGIN;
  const y = platform === 'darwin' ? work.y + MARGIN : work.y + work.height - height - MARGIN;
  return { x, y, width: CARD.width, height };
}
