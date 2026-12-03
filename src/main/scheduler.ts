import { powerMonitor } from 'electron';
import { createTicker, type TickerDeps } from '../core/display/ticker.ts';
import { onClockChange } from './clockChange.ts';

/** The display clock, also refreshed when the computer wakes, the screen unlocks or the clock is set. */
export function startScheduler(
  deps: Pick<TickerDeps, 'agenda' | 'recording' | 'render'>,
  platform: string = process.platform,
) {
  const ticker = createTicker({
    ...deps,
    now: () => new Date(),
    setTimer(fn, ms) {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    onError: (e) => console.error('display update failed:', e instanceof Error ? e.message : 'unknown error'),
  });
  powerMonitor.on('resume', ticker.refresh);
  powerMonitor.on('unlock-screen', ticker.refresh);
  onClockChange(ticker.refresh, platform);
  ticker.start();
  return ticker;
}
