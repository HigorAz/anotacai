import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { MODELS } from '../../../src/core/models/catalog.ts';
import { e2eModelOptions } from '../../../src/stt/e2eModel.ts';
import { singleFile } from './world.ts';

const model = {
  ...singleFile(Buffer.from('model')),
  url: 'https://github.com/k2-fsa/x/releases/download/t/m.bin',
};

test('the test build takes the model and the detector from the file, and only those', () => {
  const options = e2eModelOptions(
    JSON.stringify({ port: 4567, models: { 'parakeet-v3': model, vad: model } }),
  );
  expect(options.catalog?.['parakeet-v3']).toEqual(model);
  expect(options.catalog?.vad).toEqual(model);
  expect(options.catalog?.embedding).toEqual(MODELS.embedding);
});

test('every address is asked of the server of the test on 127.0.0.1, by host and path', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.headers.host} ${req.url}`);
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    const { fetch } = e2eModelOptions(JSON.stringify({ port, models: { 'parakeet-v3': model, vad: model } }));
    const answer = await fetch?.('https://github.com/k2-fsa/x/releases/download/t/m.bin?a=1');
    expect(await answer?.text()).toBe('ok');
    expect(seen).toEqual([`127.0.0.1:${port} /github.com/k2-fsa/x/releases/download/t/m.bin?a=1`]);
  } finally {
    server.close();
  }
});

test.each([
  ['no port', { models: { 'parakeet-v3': model, vad: model } }],
  ['a port that is no number', { port: '80', models: { 'parakeet-v3': model, vad: model } }],
  ['no models', { port: 1 }],
  ['no detector', { port: 1, models: { 'parakeet-v3': model } }],
])('a file with %s is refused', (_what, given) => {
  expect(() => e2eModelOptions(JSON.stringify(given))).toThrow(
    'a test build downloads the model from 127.0.0.1 only',
  );
});
