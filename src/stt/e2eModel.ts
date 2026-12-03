import { MODELS, type Model } from '../core/models/catalog.ts';
import type { ModelStoreOptions } from './models.ts';

// Used only under `__E2E__`, so none of this is in the app that ships. The test build downloads a small model the
// test made, from the test's server on this computer, under the real GitHub addresses: the checks of the
// addresses, the sizes and the checksums run as they do for the real model.

const REFUSED = 'a test build downloads the model from 127.0.0.1 only';

/** `text`: the file ANOTACAI_E2E_MODEL names, `{ port, models: { 'parakeet-v3', vad } }`. */
export function e2eModelOptions(text: string): ModelStoreOptions {
  const given = JSON.parse(text) as { port?: unknown; models?: Record<string, Model | undefined> };
  const { port, models } = given;
  const model = models?.['parakeet-v3'];
  const vad = models?.vad;
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    typeof model !== 'object' ||
    typeof vad !== 'object'
  )
    throw new Error(REFUSED);
  const local: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    return fetch(`http://127.0.0.1:${port}/${url.host}${url.pathname}${url.search}`, init);
  };
  return { catalog: { ...MODELS, 'parakeet-v3': model, vad }, fetch: local };
}
