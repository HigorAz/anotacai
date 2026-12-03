import { z } from 'zod';

// Between the main process and the model process, which runs ensureModel. Each download has a number, so that
// what a stopped one says late is told apart. A failure is a code, never an error's words or a path.

const n = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const RequestSchema = z.discriminatedUnion('type', [
  // set: what is downloaded; without it the setup (the speech model and what comes with it). speakers: the speaker
  // models alone; turbo: the second speech model (core/models/turbo.ts).
  z.strictObject({ type: z.literal('start'), n, set: z.enum(['speakers', 'turbo']).optional() }),
  z.strictObject({ type: z.literal('cancel'), n }),
]);
export type ModelRequest = z.infer<typeof RequestSchema>;

const EventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('progress'),
    n,
    phase: z.enum(['verify', 'download', 'unpack']),
    done: bytes,
    total: bytes,
  }),
  // The folder ensureModel answered with, as it answered it: the transcription loads from there.
  z.strictObject({
    type: z.literal('done'),
    n,
    dir: z
      .string()
      .max(4096)
      .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/),
  }),
  z.strictObject({
    type: z.literal('failed'),
    n,
    code: z.string().regex(/^[a-z-]{1,40}$/),
  }),
]);
export type ModelEvent = z.infer<typeof EventSchema>;

export function parseModelRequest(message: unknown): ModelRequest | undefined {
  const parsed = RequestSchema.safeParse(message);
  return parsed.success ? parsed.data : undefined;
}

export function parseModelEvent(message: unknown): ModelEvent | undefined {
  const parsed = EventSchema.safeParse(message);
  return parsed.success ? parsed.data : undefined;
}

/** What a failure says over the line: the code of a ModelError, or of an error of the system; `worker` else. */
export function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z-]{1,40}$/.test(code) ? code : 'worker';
}
