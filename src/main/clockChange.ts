import { systemPreferences } from 'electron';

/**
 * Calls back when the clock of the computer is set, on macOS. There is no hook on Windows: it tells only windows, so
 * Anotaçaí would need a hidden one for this, which was not proven to hear it and could end the start by throwing.
 * There the next tick, at most 60 s later, reads the new clock.
 */
export function onClockChange(fn: () => void, platform: string = process.platform): void {
  if (platform !== 'darwin') return;
  try {
    systemPreferences.subscribeLocalNotification('NSSystemClockDidChangeNotification', () => fn());
  } catch (e) {
    // The next tick shows it all the same.
    console.error('clock changes are not heard:', e instanceof Error ? e.message : 'unknown error');
  }
}
