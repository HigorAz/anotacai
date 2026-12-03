import { statSync } from 'node:fs';
import { join } from 'node:path';
import { MODELS, type Model, type ModelId, modelDir } from '../../core/models/catalog.ts';

// Whether the models a transcription needs are in place, by the sizes of their files. Installing and hashing them
// is the first-run setup's work (ensureModel); this only decides whether there is anything to load, without
// reading 671 MB at every launch and without ever downloading.
export function modelsInstalled(
  dir: string,
  ids: readonly ModelId[] = ['parakeet-v3', 'vad'],
  catalog: Record<ModelId, Model> = MODELS,
): boolean {
  return ids.every((id) =>
    catalog[id].files.every(
      (f) => statSync(join(modelDir(id, dir), f.name), { throwIfNoEntry: false })?.size === f.bytes,
    ),
  );
}
