import { ModelError } from './errors.ts';

export type TarPart = { type: 'file'; name: string; bytes: number } | { type: 'data'; data: Uint8Array };

const BLOCK = 512;
const refuse = (what: string) => new ModelError('archive', `The model archive was refused: ${what}.`);

function text(header: Uint8Array, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  const used = end < 0 ? field : field.subarray(0, end);
  if (used.some((b) => b < 0x20 || b > 0x7e)) throw refuse('a name with unusual characters');
  return String.fromCharCode(...used);
}

function octal(header: Uint8Array, start: number, length: number): number {
  const field = String.fromCharCode(...header.subarray(start, start + length));
  const digits = /^ *([0-7]{1,11})[ \0]+$/.exec(field)?.[1];
  if (digits === undefined) throw refuse('a number it cannot read');
  return Number.parseInt(digits, 8);
}

/** Undefined for a folder. Only plain files and folders with plain relative names are accepted. */
function parse(header: Uint8Array): { name: string; bytes: number } | undefined {
  const sum = header.reduce((total, b, i) => total + (i >= 148 && i < 156 ? 0x20 : b), 0);
  if (octal(header, 148, 8) !== sum) throw refuse('a damaged header');
  if (String.fromCharCode(...header.subarray(257, 265)) !== 'ustar\x0000') throw refuse('another format');
  const type = header[156];
  const folder = type === 0x35;
  if (!folder && type !== 0x30 && type !== 0) throw refuse('a link or special entry');
  const prefix = text(header, 345, 155);
  const name = (prefix === '' ? '' : `${prefix}/`) + text(header, 0, 100);
  const path = folder && name.endsWith('/') ? name.slice(0, -1) : name;
  if (/[\\:]/.test(path) || path.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw refuse('a path outside its folder');
  }
  const bytes = octal(header, 124, 12);
  if (!folder) return { name, bytes };
  if (bytes !== 0) throw refuse('a folder with content');
  return undefined;
}

/**
 * Reads a plain ustar file, the only kind the pinned archives use (checked on the headers of all three).
 * Every entry is checked, also those the caller does not want.
 */
export async function* readTar(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<TarPart> {
  const header = new Uint8Array(BLOCK);
  let filled = 0;
  let content = 0;
  let padding = 0;
  let emptyBlocks = 0;
  for await (const chunk of chunks) {
    let at = 0;
    while (at < chunk.length) {
      if (content > 0) {
        const data = chunk.subarray(at, at + content);
        at += data.length;
        content -= data.length;
        yield { type: 'data', data };
      } else if (padding > 0) {
        const skip = Math.min(padding, chunk.length - at);
        at += skip;
        padding -= skip;
      } else {
        const part = chunk.subarray(at, at + BLOCK - filled);
        header.set(part, filled);
        at += part.length;
        filled += part.length;
        if (filled < BLOCK) continue;
        filled = 0;
        if (header.every((b) => b === 0)) {
          emptyBlocks++;
          continue;
        }
        if (emptyBlocks > 0) throw refuse('content after its end');
        const file = parse(header);
        if (!file) continue;
        content = file.bytes;
        padding = (BLOCK - (file.bytes % BLOCK)) % BLOCK;
        yield { type: 'file', ...file };
      }
    }
  }
  if (content > 0 || padding > 0 || filled > 0 || emptyBlocks < 2) throw refuse('it is cut short');
}
