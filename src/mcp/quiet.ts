import { Writable } from 'node:stream';

// Imported before anything else. Standard output carries the protocol and nothing else, whatever a package prints:
// only `protocolOut` reaches it. Standard error carries short codes, never text from a file or an error.

const toStdout = process.stdout.write.bind(process.stdout);
const toStderr = process.stderr.write.bind(process.stderr);

const MAX_CODES = 100;
let codes = 0;

/** One code on standard error. Many of them are not repeated without end. */
export function report(code: string): void {
  if (codes++ < MAX_CODES) toStderr(`anotacai-mcp: ${code}\n`);
}

export const protocolOut = new Writable({
  decodeStrings: false,
  write: (chunk: string | Uint8Array, _encoding, done) => {
    toStdout(chunk, (error) => done(error));
  },
});

function silence(stream: NodeJS.WriteStream, code: string): void {
  stream.write = ((_chunk: unknown, encoding?: unknown, done?: unknown): boolean => {
    report(code);
    const call = typeof encoding === 'function' ? encoding : done;
    if (typeof call === 'function') process.nextTick(call);
    return true;
  }) as typeof stream.write;
}
silence(process.stdout, 'stdout');
silence(process.stderr, 'stderr');

// Without a listener, a client that goes away would be an error nobody catches. `protocolOut` tells of it.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

process.removeAllListeners('warning'); // Node's own prints the text
process.on('warning', () => report('warning'));
process.on('uncaughtException', () => report('uncaught')); // rejections nobody handles too
