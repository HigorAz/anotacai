import { readFileSync } from 'node:fs';
import { SETUP_MODEL, SETUP_SIDE_MODELS } from '../core/firstRun/modelSetup.ts';
import { MODELS } from '../core/models/catalog.ts';
import { e2eModelOptions } from './e2eModel.ts';
import { ensureSetup, serveModels } from './modelServe.ts';
import { createModelStore } from './models.ts';

// The model download, in Electron's utility process: ensureModel of the default model, with its pinned addresses
// and checksums. The models folder comes as the only argument; starts and cancels come in messages.

// True only in the test build. Everything it guards is gone from the app that ships.
declare const __E2E__: boolean;

type UtilityPort = {
  postMessage(message: unknown): void;
  on(event: 'message', handle: (e: { data: unknown }) => void): void;
};

const utility = (process as { parentPort?: UtilityPort }).parentPort;
if (utility) {
  const dir = String(process.argv.at(-1));
  const options =
    __E2E__ && process.env.ANOTACAI_E2E_MODEL
      ? e2eModelOptions(readFileSync(process.env.ANOTACAI_E2E_MODEL, 'utf8'))
      : {};
  const store = createModelStore(options);
  const catalog = options.catalog ?? MODELS;
  serveModels(
    { send: (e) => utility.postMessage(e), listen: (h) => utility.on('message', ({ data }) => h(data)) },
    // The test build serves only the two models it made.
    ensureSetup(
      store.ensureModel,
      dir,
      options.catalog ? ['vad'] : [...SETUP_SIDE_MODELS],
      SETUP_MODEL,
      (id) => catalog[id].bytes,
    ),
    // The speaker models alone, for an install whose setup finished before they were part of it.
    ensureSetup(store.ensureModel, dir, ['segmentation'], 'embedding', (id) => catalog[id].bytes),
    // The second speech model, for Transcribe again (core/models/turbo.ts). Not in the test build.
    options.catalog
      ? undefined
      : ensureSetup(store.ensureModel, dir, ['vad'], 'whisper-turbo', (id) => catalog[id].bytes),
  );
}
