import { createDictation, type DictationPhase } from '../core/dictation/controller.ts';
import type { PasteResult } from '../core/dictation/setup.ts';
import { type DictationStrip, stripView } from '../core/dictation/strip.ts';
import { createTranscriber, MIN_SAMPLES, type TranscriberPort } from '../core/dictation/transcriber.ts';
import type { AudioSource } from '../core/recording/audioSource.ts';
import type { Timers } from '../core/recording/captures.ts';

// Dictation in the app: the key's press and release (core/dictation/controller.ts), a capture of the microphone
// alone in a hidden capture window of its own, the text from a speech process of its own (transcriber.ts), the
// vocabulary, and the paste through the helper. A short sound says when the microphone hears. The audio and the
// text stay in memory and are never logged or written; a text that cannot be typed is left on the clipboard by the
// helper (on Windows by the key script), and the owner is told so, never with the text.

export type DictationNotice =
  | 'no-model'
  | 'recording'
  | 'no-microphone'
  | 'not-trusted'
  | 'secure-input'
  | 'elevated'
  | 'no-keys'
  | 'failed';

export const DICTATION_NOTICES: Record<DictationNotice, string> = {
  'no-model': 'Dictation needs the speech model. Download it in Settings, Recording, first.',
  recording: 'Dictation is off while a recording runs.',
  'no-microphone': 'Dictation could not open the microphone. Nothing was typed.',
  'not-trusted':
    'Not typed: Anotaçaí is not allowed Accessibility (Settings, Dictation). The text is on the clipboard.',
  'secure-input': 'Not typed: a password field has the focus. The text is on the clipboard.',
  elevated:
    'Not typed: the window in front runs as administrator, where Windows lets no other app type. The text is on the clipboard.',
  'no-keys':
    'Not typed: Windows PowerShell could not be run on this computer (Settings, Dictation). The text is on the clipboard.',
  failed: 'Dictation failed. Nothing was typed.',
};

export type AppDictationDeps = {
  timers: Timers;
  now(): number;
  /** The speech model and the speech detector are in place. */
  modelReady(): boolean;
  recording(): boolean;
  /** A capture window of its own; it is started with the microphone alone and stopped after each dictation. */
  createSource(): AudioSource;
  spawnWorker(handlers: { message(m: unknown): void; exit(): void }): TranscriberPort;
  /** The owner's corrections of names and terms (vocabulary.ts). */
  vocabulary(text: string): string;
  paste(text: string): Promise<PasteResult>;
  /**
   * A dictation began: what types the text may get ready, so that it is when the text is. `drop` is called
   * instead of `paste` when nothing is typed after all.
   */
  ready?: { prepare(): void; drop(): void };
  /** The start sound, when the setting is on. */
  sound(): void;
  /** Escape while it listens; off gives Escape back. */
  escape: { on(cancel: () => void): void; off(): void };
  notify(n: DictationNotice): void;
  /** The setting: the words are shown while they are spoken (core/dictation/strip.ts). Read at each press. */
  live(): boolean;
  /** What the strip shows now; undefined takes it away. Only called for a dictation that shows its words. */
  show(view: DictationStrip | undefined): void;
  changed(phase: DictationPhase): void;
  log(code: string): void;
};

export function createAppDictation(deps: AppDictationDeps) {
  // The strip of the dictation that runs: what was said so far, while it is shown. The text is only here and in
  // the strip's window, and is never logged.
  let strip: { state: DictationStrip['state']; said: { done: string; open: string } } | undefined;
  let shown: DictationStrip | undefined;
  // The strip only shows: a window that cannot be made or told must never stand between the owner and the
  // text. Only the code of the failure is logged.
  const tell = (view: DictationStrip | undefined) => {
    try {
      deps.show(view);
    } catch {
      deps.log('dictation-strip');
    }
  };
  const show = () => {
    if (!strip) return;
    const view = stripView(strip.state, strip.said, deps.vocabulary);
    // The worker reads an open phrase again and again: the same words are sent once.
    if (shown && shown.state === view.state && shown.done === view.done && shown.open === view.open) return;
    shown = view;
    tell(view);
  };
  const hide = () => {
    if (!strip) return;
    strip = undefined;
    shown = undefined;
    tell(undefined);
  };
  const transcriber = createTranscriber({
    spawn: deps.spawnWorker,
    timers: deps.timers,
    log: deps.log,
    said(said) {
      if (!strip) return;
      strip.said = said;
      show();
    },
  });
  let source: AudioSource | undefined;
  let heard = 0;

  const controller = createDictation({
    timers: deps.timers,
    now: deps.now,
    recording: deps.recording,
    refuse: () => deps.notify('recording'),
    changed: deps.changed,
    begin() {
      heard = 0;
      const live = deps.live();
      transcriber.begin(live);
      const s = deps.createSource();
      source = s;
      s.on('pcm', (channel, pcm) => {
        if (channel !== 'me' || source !== s) return;
        if (heard === 0) deps.sound();
        heard += pcm.length;
        transcriber.audio(pcm);
      });
      s.on('ended', (channel) => {
        if (channel !== 'me' || source !== s) return;
        deps.notify('no-microphone');
        controller.cancel();
      });
      s.start({ run: 1, offset: 0 }, ['me']).catch(() => {
        if (source !== s) return;
        deps.notify('no-microphone');
        controller.cancel();
      });
      deps.escape.on(() => controller.cancel());
      // After the microphone was asked for: making the strip's window never delays the listening, and a
      // dictation that could not begin leaves no strip behind. Nothing of the worker comes before this.
      if (live) strip = { state: 'listening', said: { done: '', open: '' } };
      show();
      try {
        deps.ready?.prepare();
      } catch {
        deps.log('dictation-prepare');
      }
    },
    end(keep) {
      deps.escape.off();
      const s = source;
      source = undefined;
      // What the microphone caught up to the release comes before stop resolves.
      const stopped = s ? s.stop().catch(() => undefined) : Promise.resolve();
      if (!keep) {
        void stopped;
        hide();
        transcriber.drop();
        deps.ready?.drop();
        return;
      }
      transcriber.closing();
      // What is on the strip stays while the last phrase is made and the text is typed.
      if (strip) {
        strip.state = 'typing';
        strip.said = { done: strip.said.done, open: '' };
        show();
      }
      void stopped.then(() => text(heard));
    },
  });

  async function text(samples: number): Promise<void> {
    try {
      if (samples < MIN_SAMPLES) {
        transcriber.drop();
        deps.ready?.drop();
        return;
      }
      const said = deps.vocabulary(await transcriber.finish()).trim();
      if (said === '') {
        deps.ready?.drop();
        return;
      }
      const result = await deps.paste(said);
      if (
        result === 'not-trusted' ||
        result === 'secure-input' ||
        result === 'elevated' ||
        result === 'no-keys'
      )
        deps.notify(result);
      else if (result !== 'pasted') deps.notify('failed');
    } catch {
      deps.ready?.drop();
      deps.notify('failed');
    } finally {
      hide();
      controller.finished();
    }
  }

  return {
    phase: controller.phase,
    down(): void {
      if (controller.phase() === 'idle' && !deps.modelReady()) {
        deps.notify('no-model');
        return;
      }
      controller.down();
    },
    up: controller.up,
    cancel: controller.cancel,
    /** A recording starts: a dictation that listens is dropped, and the model's memory goes back. */
    recordingStarted(): void {
      controller.recordingStarted();
      transcriber.close();
    },
    /**
     * The recording's state changed. One that refuses dictation now (a paused one was resumed) drops a dictation
     * that listens, as a start does, and the model's memory goes back; a text already being made is still typed.
     */
    recordingChanged(): void {
      if (!deps.recording()) return;
      if (controller.phase() === 'listening') {
        controller.recordingStarted();
        deps.log('dictation-dropped-resumed');
      }
      if (controller.phase() === 'idle') transcriber.close();
    },
    close(): void {
      controller.cancel();
      transcriber.close();
    },
  };
}
