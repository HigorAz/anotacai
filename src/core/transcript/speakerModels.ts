import {
  createModelSetup,
  type EnsurePort,
  failureSentence,
  type ModelSetup,
  type ModelStep,
} from '../firstRun/modelSetup.ts';
import { MODELS } from '../models/catalog.ts';

// The two speaker models for an install whose first-run setup finished before they were part of it: downloaded
// with the same checks and the same pause and resume as the speech model, and only on a click of the owner (the
// Speakers page of the settings, or the tray line while they are missing).

export const SPEAKER_MODELS_BYTES = MODELS.segmentation.bytes + MODELS.embedding.bytes;
const SIZE = `${Math.round(SPEAKER_MODELS_BYTES / 1e6)} MB`;

/** The download, and what is unpacked beside it, of both. */
const NO_SPACE = 'There is not enough free disk space: the speaker models need about 80 MB.';

export function createSpeakerModels(deps: {
  ensure: EnsurePort;
  now: () => number;
  changed: (step: ModelStep) => void;
  present: boolean;
}): ModelSetup {
  return createModelSetup({
    ...deps,
    arrived: () => {}, // each diarization looks for them again
    total: SPEAKER_MODELS_BYTES,
    sentence: (code) => (code === 'no-space' ? NO_SPACE : failureSentence(code)),
  });
}

export type ModelLine = { label: string; click?: () => void; enabled?: boolean };

/** The tray line while the speaker models are missing and voices would be told apart (`wanted`). */
export function speakerModelLine(step: ModelStep, wanted: boolean, start: () => void): ModelLine | undefined {
  if (!wanted || step.state === 'ready') return undefined;
  if (step.state === 'downloading') {
    const share = step.total > 0 ? Math.floor((100 * step.done) / step.total) : 0;
    return { label: `Downloading speaker models... ${Math.min(100, share)}%`, enabled: false };
  }
  return { label: `Download speaker models (${SIZE})`, click: start };
}
