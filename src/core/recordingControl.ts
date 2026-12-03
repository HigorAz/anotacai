import type { Language } from './recording/language.ts';

/**
 * What the windows and hotkeys may ask of recording. The recording itself comes with its own task; until then
 * the app has none, so `available()` is false and nothing offers to record.
 */
export type RecordingControl = {
  available(): boolean;
  /**
   * Without an event, a recording of no meeting. `language`: the main language the owner chose where Rec was
   * pressed; without it, the default (recording/languageRule.ts).
   */
  start(eventId?: string, language?: Language): Promise<{ ok: boolean; code?: string }>;
  /** The pause hotkey: pauses a recording, resumes a paused one, nothing otherwise. */
  togglePause?(): void;
  /** The record hotkey: starts a recording of no meeting when none runs, stops the one that records or is paused. */
  toggleRecord?(): Promise<{ ok: boolean; code?: string }>;
  /**
   * The video hotkey: starts a recording of the system audio alone, named after the window in front, when none
   * runs; stops the one it started. Another recording that runs is left alone (code `busy`).
   */
  toggleVideo?(): Promise<{ ok: boolean; code?: string }>;
};

export const NO_RECORDING: RecordingControl = {
  available: () => false,
  start: async () => ({ ok: false, code: 'unavailable' }),
};
