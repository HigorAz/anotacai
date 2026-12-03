import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { realDisk, replaceFile } from '../../core/recording/disk.ts';
import type { Cipher } from '../../core/secrets.ts';
import { createVoiceMemory, type VoiceMemory } from '../../core/transcript/voiceMemory.ts';

// Voice memory on this computer: one encrypted file in a folder of app data that only the owner can open (0700
// and 0600 where modes exist). The folder is made with the first print, so with the switch off there is nothing at
// all. The file keeps the name it had in clear, so that an old one is replaced by its encrypted copy in one step.

export const VOICES_DIR = 'voices';
const FILE = 'voices.json';

export function createAppVoiceMemory(parts: {
  appData: string;
  on(): boolean;
  cipher: Cipher;
  log?(code: string): void;
  changed?(): void;
}): VoiceMemory {
  const dir = join(parts.appData, VOICES_DIR);
  const path = join(dir, FILE);
  return createVoiceMemory({
    on: parts.on,
    cipher: parts.cipher,
    ...(parts.log && { log: parts.log }),
    ...(parts.changed && { changed: parts.changed }),
    store: {
      read() {
        try {
          return readFileSync(path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw e;
        }
      },
      write(data) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        replaceFile(realDisk, path, data);
      },
      remove: () => rmSync(dir, { recursive: true, force: true }),
    },
  });
}
