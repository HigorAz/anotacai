import type { Cipher } from '../../../../src/core/secrets.ts';

// A stand-in for the system's encryption (Electron's safeStorage), which a unit test does not have. Its bytes start
// with a version mark (`v10`, as Chromium's are said to; not measured here), then a key byte: what another key wrote
// cannot be decrypted.
export function fakeCipher(o: { available?: () => boolean; key?: number; stale?: boolean } = {}) {
  const key = o.key ?? 0x5a;
  const flip = (bytes: Uint8Array) => Buffer.from(bytes.map((b) => b ^ key));
  const counts = { encrypted: 0, decrypted: 0 };
  const cipher: Cipher = {
    available: async () => o.available?.() ?? true,
    async encrypt(text) {
      counts.encrypted++;
      return Buffer.concat([Buffer.from('v10'), Buffer.from([key]), flip(Buffer.from(text, 'utf8'))]);
    },
    async decrypt(data) {
      if (data.subarray(0, 3).toString() !== 'v10' || data[3] !== key) throw new Error('not decrypted');
      counts.decrypted++;
      return { text: flip(data.subarray(4)).toString('utf8'), stale: o.stale ?? false };
    },
  };
  return Object.assign(cipher, { counts });
}
