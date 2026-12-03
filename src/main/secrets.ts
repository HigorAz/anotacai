import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import { type Cipher, encryptionUsable, SecretStore } from '../core/secrets.ts';

/** The encryption of the system, for the secrets and the voice memory. Only after the app is ready. */
export function systemCipher(platform: string = process.platform): Cipher {
  return {
    available: async () => {
      const backend = platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined;
      return encryptionUsable(platform, await safeStorage.isAsyncEncryptionAvailable(), backend);
    },
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data);
      return { text: result, stale: shouldReEncrypt };
    },
  };
}

/** Secrets of the app, encrypted by the system. Only after the app is ready. */
export function createSecrets(platform: string = process.platform): SecretStore {
  return new SecretStore({ dir: join(app.getPath('userData'), 'secrets'), cipher: systemCipher(platform) });
}
