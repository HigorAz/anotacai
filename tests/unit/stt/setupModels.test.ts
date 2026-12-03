import { expect, test } from 'vitest';
import { SETUP_SIDE_MODELS } from '../../../src/core/firstRun/modelSetup.ts';
import { MODELS } from '../../../src/core/models/catalog.ts';

test('the first-run setup brings the speech detector and both speaker models, with their checksums', () => {
  expect(SETUP_SIDE_MODELS).toEqual(['vad', 'segmentation', 'embedding']);
  for (const id of SETUP_SIDE_MODELS) expect(MODELS[id].sha256).toMatch(/^[0-9a-f]{64}$/);
  // 36 MB more than the detector, as the window does not say.
  const speakers = MODELS.segmentation.bytes + MODELS.embedding.bytes;
  expect(Math.round(speakers / 1e6)).toBe(37);
});
