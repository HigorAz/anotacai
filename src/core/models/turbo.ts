import {
  createModelSetup,
  type EnsurePort,
  failureSentence,
  type ModelSetup,
  type ModelStep,
} from '../firstRun/modelSetup.ts';
import { MODELS } from './catalog.ts';

// The second speech model (design section 9): Whisper large-v3-turbo, for Transcribe again. Downloaded only on a
// click of the owner in the settings, through the model process with its pinned address and checksum and the same
// folder checks as the first-run models, with pause and resume. Transcribe again uses it once it is in place
// (recording.ts otherModel); the live transcription stays on Parakeet, which is fast enough for the live window.
//
// Engine hints for the vocabulary are not done: the model takes none. The vocabulary works as correction rules
// after transcription and as context for the summary (ruling of the final fix wave).

export const TURBO_BYTES = MODELS['whisper-turbo'].bytes;
const NO_SPACE = 'There is not enough free disk space: Whisper turbo needs about 1.6 GB.';

export function createTurboModel(deps: {
  ensure: EnsurePort;
  now: () => number;
  changed: (step: ModelStep) => void;
  present: boolean;
}): ModelSetup {
  return createModelSetup({
    ...deps,
    arrived: () => {}, // Transcribe again looks for it at each start
    total: TURBO_BYTES,
    sentence: (code) => (code === 'no-space' ? NO_SPACE : failureSentence(code)),
  });
}
