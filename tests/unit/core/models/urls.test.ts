import { expect, test } from 'vitest';
import { assertAllowedUrl } from '../../../../src/core/models/urls.ts';

test.each([
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  'https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sig=x',
  'https://GitHub.com:443/a',
])('allows %s', (url) => {
  expect(() => assertAllowedUrl(url)).not.toThrow();
});

test.each([
  'http://github.com/a',
  'ftp://github.com/a',
  'file:///etc/hosts',
  'https://github.com:8443/a',
  'https://user@github.com/a',
  'https://user:pass@github.com/a',
  'https://api.github.com/a',
  'https://raw.githubusercontent.com/a',
  'https://github.com.example.com/a',
  'https://example.com/github.com',
  'https://github.com@example.com/a',
  'https://xrelease-assets.githubusercontent.com/a',
  'https://127.0.0.1/a',
  'https://github.com./a',
  'not an address',
  '',
])('refuses %s', (url) => {
  expect(() => assertAllowedUrl(url)).toThrow(expect.objectContaining({ code: 'url-refused' }));
});

test('an address is read relative to the one that sent it', () => {
  expect(assertAllowedUrl('/b?c=1', 'https://github.com/a').href).toBe('https://github.com/b?c=1');
  expect(() => assertAllowedUrl('//example.com/b', 'https://github.com/a')).toThrow();
});

test('a refusal names the host and never the query, which may hold a signature', () => {
  expect(() => assertAllowedUrl('https://example.com/a?sig=topsecret')).toThrow(
    expect.objectContaining({ message: expect.stringMatching(/example\.com(?!.*topsecret)/) }),
  );
});
