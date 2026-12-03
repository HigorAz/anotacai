import { lstatSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { localTime } from './manifest.ts';

// An audio or video file the owner brings: which ones are taken, how large they may be, what the session of it is
// called and when it began, and its samples as the app keeps them (16 kHz mono 16-bit). Decoding is Chromium's, in a
// hidden window of the app; on macOS a video is first made a 16 kHz WAV by the system's afconvert, which reads it a
// little at a time, where Chromium would hold the whole file and its sound in memory (main/services/videoImport.ts).

export const AUDIO_FORMATS = ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'webm'] as const;
/** Only their sound is kept. Chromium decodes their sound (measured with Electron 45.4.1), and so does afconvert. */
export const VIDEO_FORMATS = ['mp4', 'mov', 'm4v'] as const;
/** What is taken. Anything else is refused before it is read. */
export const IMPORT_FORMATS = [...AUDIO_FORMATS, ...VIDEO_FORMATS] as const;

const RATE = 16_000;
const TITLE_MAX = 200;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** The extension of a file name, lower case, or undefined when it has none (".m4a" alone is a name, not one). */
function extensionOf(name: string): string | undefined {
  const base = name.split(/[\\/]/).at(-1) ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : undefined;
}

/** Whether a file is one of VIDEO_FORMATS by its name. */
export function isVideo(name: string): boolean {
  const ext = extensionOf(name);
  return ext !== undefined && (VIDEO_FORMATS as readonly string[]).includes(ext);
}

/**
 * The largest file of this kind taken, in bytes. Audio: 2 GB. A video on macOS: 20 GB, since it is converted a
 * little at a time; elsewhere it is decoded whole in memory, so 500 MB. The length limit applies to every file.
 */
export function importLimit(name: string, platform: string): number {
  if (!isVideo(name)) return 2 * GB;
  return platform === 'darwin' ? 20 * GB : 500 * MB;
}

/** 'format' when the file is not one of IMPORT_FORMATS by its name. */
export function importRefusal(name: string): 'format' | undefined {
  const ext = extensionOf(name);
  return ext !== undefined && (IMPORT_FORMATS as readonly string[]).includes(ext) ? undefined : 'format';
}

/**
 * The title is the file's name without its extension. The start: the file's time, when a recorder wrote its end,
 * less how long it is, in timeZone.
 */
export function importFacts(
  name: string,
  fileTimeMs: number,
  samples: number,
  timeZone?: string,
): { title: string; startedAt: string } {
  const base = name.split(/[\\/]/).at(-1) ?? '';
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim();
  const title = Array.from(stem).slice(0, TITLE_MAX).join('') || 'Imported audio';
  const start = Math.round((fileTimeMs - (samples / RATE) * 1000) / 1000) * 1000;
  return { title, startedAt: localTime(start, timeZone) };
}

/** The mean of the channels, as 16-bit samples; beyond full scale it is clipped. */
export function toMono16(channels: readonly Float32Array[]): Int16Array {
  const length = Math.min(...channels.map((c) => c.length), channels.length === 0 ? 0 : Infinity);
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const c of channels) sum += c[i] ?? 0;
    const v = sum / channels.length;
    out[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32768);
  }
  return out;
}

/** A full path on this computer; never a network share (UNC on Windows) or a relative path. */
export function isLocalPath(path: string, platform: string): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(path);
  return path.startsWith('/') && !path.startsWith('//');
}

/**
 * Whether a path a window sent may be imported: a full local path to a regular file that is not a link, with an
 * extension of IMPORT_FORMATS, and not inside any of `notIn` (the app's data, the notes folders), by its real path
 * and, where file systems ignore case, in any case.
 */
export function importablePath(
  path: string,
  options: { platform: string; notIn: readonly string[] },
): boolean {
  const { platform, notIn } = options;
  if (!isLocalPath(path, platform) || importRefusal(path) !== undefined) return false;
  try {
    if (!lstatSync(path).isFile()) return false;
    const fold = (p: string) => (platform === 'darwin' || platform === 'win32' ? p.toLowerCase() : p);
    const real = fold(realpathSync.native(path));
    return notIn.every((dir) => {
      let folder: string;
      try {
        folder = realpathSync.native(dir);
      } catch {
        folder = resolve(dir);
      }
      const inside = fold(folder.endsWith(sep) ? folder : `${folder}${sep}`);
      return !real.startsWith(inside);
    });
  } catch {
    return false;
  }
}
