import { MODELS } from '../models/catalog.ts';
import { throttle } from '../models/throttle.ts';

// The download of the speech model in the first-run window. Nothing starts without a click. Pause stops the
// download and keeps what arrived (ensureModel keeps the part on a cancel); resume asks for the rest. When the
// model is in place, `arrived` is told once, so that the transcription can load it and catch up on what was
// recorded before.

/** The default model: what the window says, verbatim, and what the progress counts in before it is told. */
export const SETUP_MODEL = 'parakeet-v3';
export const MODEL_SIZE = {
  bytes: MODELS[SETUP_MODEL].bytes,
  text: '487 MB download, 671 MB on disk',
} as const;

/**
 * The small models the setup brings before the speech model, with the same checks: the speech detector, which the
 * transcription loads with it, and the two speaker models (37 MB), which tell the voices of a meeting apart.
 */
export const SETUP_SIDE_MODELS = ['vad', 'segmentation', 'embedding'] as const;

/** At most 4 updates a second reach the window. */
export const PROGRESS_MS = 250;

export type SetupProgress = { phase: 'verify' | 'download' | 'unpack'; done: number; total: number };
export type ModelStep = SetupProgress &
  (
    | { state: 'missing' }
    | { state: 'downloading' }
    | { state: 'paused' }
    | { state: 'failed'; sentence: string }
    | { state: 'ready' }
  );

/**
 * Runs ensureModel for the default model and answers with the models folder it answered (`dirname` of its
 * answer), which is the one to load from. Rejects with an error whose `code` says why.
 */
export type EnsurePort = (progress: (p: SetupProgress) => void, signal: AbortSignal) => Promise<string>;

const SENTENCES: Record<string, string> = {
  network: 'The connection was lost. Resume to continue from where it stopped.',
  stalled: 'The connection was lost. Resume to continue from where it stopped.',
  http: 'The server did not send the model. Try again later.',
  'url-refused': 'The server did not send the model. Try again later.',
  size: 'The download was damaged, so it was deleted. Try again to download it fresh.',
  checksum: 'The download was damaged, so it was deleted. Try again to download it fresh.',
  archive: 'The download was damaged, so it was deleted. Try again to download it fresh.',
  // What ensureModel checks for: the download and the files it unpacks to, side by side (1158 MB).
  'no-space': 'There is not enough free disk space: installing the model needs about 1.2 GB.',
  busy: 'Another copy of Anotaçaí is installing the model. Try again when it is done.',
  disk: 'The model could not be saved on this computer. Try again.',
};
const GENERAL = 'The download stopped unexpectedly. Try again.';

/** What the window says when the download failed: one plain sentence, never a code or a path. */
export function failureSentence(code: string): string {
  return Object.hasOwn(SENTENCES, code) ? (SENTENCES[code] ?? GENERAL) : GENERAL;
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'worker';
}

export type ModelSetup = {
  step(): ModelStep;
  /** Download, resume or try again: a click of the owner. */
  start(): void;
  pause(): void;
};

export function createModelSetup(deps: {
  ensure: EnsurePort;
  /** Milliseconds, on a clock that does not go back. */
  now: () => number;
  changed: (step: ModelStep) => void;
  /** The models folder, as ensureModel answered it. */
  arrived: (dir: string) => void;
  /** The model is in place already. */
  present: boolean;
  /** What the progress counts in before it is told: the speech model's size unless given. */
  total?: number;
  /** The sentence of a failure: failureSentence unless given. */
  sentence?: (code: string) => string;
}): ModelSetup {
  let progress: SetupProgress = { phase: 'download', done: 0, total: deps.total ?? MODEL_SIZE.bytes };
  const sentenceOf = deps.sentence ?? failureSentence;
  let step: ModelStep = { ...progress, state: deps.present ? 'ready' : 'missing' };
  let attempt = 0;
  let controller: AbortController | undefined;
  const due = throttle(PROGRESS_MS);

  function set(next: ModelStep): void {
    step = next;
    due(deps.now()); // a change of state counts as an update
    deps.changed(step);
  }

  function start(): void {
    if (step.state === 'downloading' || step.state === 'ready') return;
    const mine = ++attempt;
    controller = new AbortController();
    const { signal } = controller;
    set({ ...progress, state: 'downloading' });
    const onProgress = (p: SetupProgress) => {
      if (mine !== attempt || step.state !== 'downloading') return;
      progress = { phase: p.phase, done: p.done, total: p.total };
      step = { ...progress, state: 'downloading' };
      if (due(deps.now())) deps.changed(step);
    };
    let running: Promise<string>;
    try {
      running = deps.ensure(onProgress, signal);
    } catch (error) {
      running = Promise.reject(error);
    }
    running.then(
      (dir) => {
        if (mine !== attempt) return;
        set({ ...progress, state: 'ready' });
        try {
          deps.arrived(dir);
        } catch {
          // The model is in place whatever the transcription makes of it.
        }
      },
      (error: unknown) => {
        if (mine !== attempt) return;
        // A cancel nobody asked for is no pause: it has the general sentence.
        set({ ...progress, state: 'failed', sentence: sentenceOf(codeOf(error)) });
      },
    );
  }

  function pause(): void {
    if (step.state !== 'downloading') return;
    attempt++;
    controller?.abort();
    set({ ...progress, state: 'paused' });
  }

  return { step: () => step, start, pause };
}

/**
 * What the transcription does when the model arrives: it loads the model, then is handed the finished sessions
 * that have no transcript yet (the same catch-up as at launch). Sessions handed over before wait for the load.
 */
export function modelArrival(parts: { load(dir: string): void; catchUp(): unknown }): (dir: string) => void {
  return (dir) => {
    parts.load(dir);
    parts.catchUp();
  };
}
