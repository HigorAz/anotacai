// The messages of the hidden decode window of imported files: its page is in src/renderer/decode, its window in
// src/main/decode.ts. The main process checks the shape of each one; a piece is 16 kHz mono 16-bit samples in order.

export const DECODE_INPUT = 'decode:input';
export const DECODE_OUTPUT = 'decode:output';
/** Samples per piece the window sends back: 10 s. */
export const DECODE_PIECE = 160_000;

export type DecodeInput = { id: number; bytes: ArrayBuffer | Uint8Array };
export type DecodeMessage =
  | { type: 'ready' }
  | { type: 'length'; id: number; samples: number } // before the pieces, so a file too long goes at once
  | { type: 'pcm'; id: number; pcm: ArrayBuffer }
  | { type: 'done'; id: number; samples: number }
  | { type: 'failed'; id: number };

export function parseDecodeMessage(value: unknown): DecodeMessage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const m = value as Record<string, unknown>;
  const id = Number.isSafeInteger(m.id) ? (m.id as number) : undefined;
  if (m.type === 'ready') return { type: 'ready' };
  if (id === undefined) return undefined;
  if (m.type === 'failed') return { type: 'failed', id };
  const samples =
    Number.isSafeInteger(m.samples) && (m.samples as number) >= 0 ? (m.samples as number) : undefined;
  if (m.type === 'done' && samples !== undefined) return { type: 'done', id, samples };
  if (m.type === 'length' && samples !== undefined) return { type: 'length', id, samples };
  // Between processes an ArrayBuffer may arrive as a view of one.
  const pcm =
    m.pcm instanceof ArrayBuffer
      ? m.pcm
      : ArrayBuffer.isView(m.pcm)
        ? new Uint8Array(m.pcm.buffer, m.pcm.byteOffset, m.pcm.byteLength).slice().buffer
        : undefined;
  if (m.type === 'pcm' && pcm && pcm.byteLength % 2 === 0 && pcm.byteLength <= DECODE_PIECE * 2)
    return { type: 'pcm', id, pcm };
  return undefined;
}

/**
 * Hands the length and then each piece of one decode on as they come. 'failed' when what came does not add up, or
 * `piece` or `length` throws; error() is then what they threw, so its cause reaches the caller.
 */
export function piecesTo(
  piece: (pcm: Int16Array) => void,
  length?: (samples: number) => void,
): { add(message: DecodeMessage): 'more' | 'done' | 'failed'; error(): unknown } {
  let total = 0;
  let thrown: unknown;
  const take = (work: () => void): boolean => {
    try {
      work();
      return true;
    } catch (e) {
      thrown = e;
      return false;
    }
  };
  return {
    add(message) {
      if (thrown !== undefined) return 'failed';
      if (message.type === 'length') return take(() => length?.(message.samples)) ? 'more' : 'failed';
      if (message.type === 'pcm') {
        if (!take(() => piece(new Int16Array(message.pcm)))) return 'failed';
        total += message.pcm.byteLength / 2;
        return 'more';
      }
      if (message.type === 'done') return message.samples === total ? 'done' : 'failed';
      return message.type === 'failed' ? 'failed' : 'more';
    },
    error: () => thrown,
  };
}

/**
 * What the decode window may load: its own page and the built assets beside it (renderer/assets, where the
 * bundler puts its script), by their file addresses on this computer. Nothing else, not even another page of
 * the app.
 */
export function isDecodeRequest(url: string, page: string): boolean {
  let asked: URL;
  let own: URL;
  try {
    asked = new URL(url);
    own = new URL(page);
  } catch {
    return false;
  }
  if (asked.protocol !== 'file:' || asked.host !== '' || own.protocol !== 'file:') return false;
  if (asked.pathname === own.pathname) return true;
  const assets = `${own.pathname.split('/').slice(0, -2).join('/')}/assets/`;
  const rest = asked.pathname.slice(assets.length);
  // One file right in that folder; an encoded character could hide a separator or a step up.
  return asked.pathname.startsWith(assets) && rest !== '' && !rest.includes('/') && !rest.includes('%');
}
