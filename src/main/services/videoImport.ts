import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isVideo } from '../../core/recording/importAudio.ts';
import { readWav, wavSamples } from '../../stt/wavFile.ts';
import type { ImportDeps } from './importService.ts';

// The sound of a video file, for an import. Chromium decodes the sound of mp4 and mov files, but the decode window
// is given the whole file and decodes all of it at once (decode.ts), which a film of a few GB would not survive. On
// macOS the system's own afconvert makes a 16 kHz mono 16-bit WAV of it instead, reading it a little at a time, into
// the staging folder of imports, which is emptied at launch; that file is read in pieces and removed. Audio files,
// and videos on other systems (with their lower size limit, importLimit), go to Chromium as before. No file name or
// title is logged here; the caller logs codes.

type Decode = ImportDeps['decode'];

export const AFCONVERT = '/usr/bin/afconvert';
const CONVERT_TIMEOUT_MS = 30 * 60_000;

export type ConvertChild = {
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal: 'SIGKILL'): unknown;
};
export type ConvertSpawn = (
  command: string,
  args: string[],
  options: { shell: false; env: Record<string, string>; stdio: 'ignore' },
) => ConvertChild;

/**
 * Converts `input` to a 16 kHz mono 16-bit WAV at `output` with afconvert, by its full path, with no shell and no
 * environment. Both paths must be absolute: one that begins with a dash would read as an option. Rejects when it
 * fails, cannot start, or takes longer than `timeoutMs` (it is then killed).
 */
export function afconvert(
  options: { spawn?: ConvertSpawn; timeoutMs?: number } = {},
): (input: string, output: string) => Promise<void> {
  const spawn = options.spawn ?? (nodeSpawn as unknown as ConvertSpawn);
  const timeoutMs = options.timeoutMs ?? CONVERT_TIMEOUT_MS;
  return (input, output) =>
    new Promise<void>((resolve, reject) => {
      if (!isAbsolute(input) || !isAbsolute(output) || input.startsWith('-') || output.startsWith('-')) {
        reject(new Error('afconvert: paths must be absolute'));
        return;
      }
      let child: ConvertChild;
      try {
        child = spawn(AFCONVERT, ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', input, output], {
          shell: false,
          env: {},
          stdio: 'ignore',
        });
      } catch {
        reject(new Error('afconvert: could not start'));
        return;
      }
      let over = false;
      const end = (error?: Error) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        end(new Error('afconvert: timeout'));
      }, timeoutMs);
      child.on('error', () => end(new Error('afconvert: could not start')));
      child.on('close', (code, signal) =>
        end(code === 0 && signal === null ? undefined : new Error(`afconvert: ${code ?? signal}`)),
      );
    });
}

/**
 * The import's decode: on macOS a video is converted first and its WAV read in pieces, the length told before them;
 * anything else goes to `decode`. What `piece` or `length` throws reaches the caller as it was. The WAV is removed
 * however it ends.
 */
export function videoFirst(deps: {
  platform: string;
  staging: string;
  decode: Decode;
  convert(input: string, output: string): Promise<void>;
  /** A name for the WAV in the staging folder, without its extension. */
  newName(): string;
}): Decode {
  return async (path, piece, length) => {
    if (deps.platform !== 'darwin' || !isVideo(path)) return deps.decode(path, piece, length);
    mkdirSync(deps.staging, { recursive: true, mode: 0o700 });
    const wav = join(deps.staging, `${deps.newName()}.wav`);
    try {
      await deps.convert(path, wav);
      length?.(await wavSamples(wav));
      for await (const pcm of readWav(wav)) piece(pcm);
    } finally {
      rmSync(wav, { force: true });
    }
  };
}
