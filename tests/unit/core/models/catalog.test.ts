import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { MODEL_IDS, MODELS, modelPaths } from '../../../../src/core/models/catalog.ts';
import { assertAllowedUrl } from '../../../../src/core/models/urls.ts';

describe.each(MODEL_IDS)('%s', (id) => {
  const model = MODELS[id];

  test('is pinned to one https file of the sherpa-onnx releases', () => {
    expect(model.url).toMatch(
      /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/[a-z-]+\/[\w.-]+$/,
    );
    expect(() => assertAllowedUrl(model.url)).not.toThrow();
    expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(model.bytes).toBeGreaterThan(100_000);
  });

  test('pins every file it installs', () => {
    expect(model.files.length).toBeGreaterThan(0);
    for (const f of model.files) {
      expect(f.name).toMatch(/^[a-z0-9][\w.-]+\.(onnx|txt)$/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
    expect(new Set(model.files.map((f) => f.name)).size).toBe(model.files.length);
  });

  test('unpacks exactly when the download is an archive', () => {
    expect(model.folder !== undefined).toBe(model.url.endsWith('.tar.bz2'));
    const name = new URL(model.url).pathname.split('/').at(-1);
    expect(model.tarBytes !== undefined).toBe(model.folder !== undefined);
    if (model.folder !== undefined) {
      expect(`${model.folder}.tar.bz2`).toBe(name);
      const listed = model.files.reduce((sum, f) => sum + 512 + Math.ceil(f.bytes / 512) * 512, 1024);
      expect(model.tarBytes).toBeGreaterThan(listed);
      expect(model.tarBytes).toBeLessThan(listed + 2_000_000);
    } else expect(model.files).toEqual([{ name, bytes: model.bytes, sha256: model.sha256 }]);
  });

  test('gives the recognizers only files it installs', () => {
    const paths: string[] = Object.values(modelPaths(id, 'models'));
    expect(paths.sort()).toEqual(model.files.map((f) => join('models', id, f.name)).sort());
  });
});

test('names the files the benchmark recognizers were given', () => {
  const at = (id: string, name: string) => join('/data', 'models', id, name);
  const dir = join('/data', 'models');
  expect(modelPaths('parakeet-v3', dir)).toEqual({
    encoder: at('parakeet-v3', 'encoder.int8.onnx'),
    decoder: at('parakeet-v3', 'decoder.int8.onnx'),
    joiner: at('parakeet-v3', 'joiner.int8.onnx'),
    tokens: at('parakeet-v3', 'tokens.txt'),
  });
  expect(modelPaths('whisper-turbo', dir)).toEqual({
    encoder: at('whisper-turbo', 'turbo-encoder.int8.onnx'),
    decoder: at('whisper-turbo', 'turbo-decoder.int8.onnx'),
    tokens: at('whisper-turbo', 'turbo-tokens.txt'),
  });
  expect(modelPaths('vad', dir)).toEqual({ model: at('vad', 'silero_vad.onnx') });
  expect(modelPaths('segmentation', dir)).toEqual({ model: at('segmentation', 'model.onnx') });
  expect(modelPaths('embedding', dir)).toEqual({
    model: at('embedding', '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'),
  });
});
