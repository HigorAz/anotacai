import {
  acceptSummary,
  parseSummaryOutput,
  SUMMARY_SCHEMA,
  type SummarizerBackend,
  usageOf,
} from '../summarizer.ts';
import { SummaryError } from '../summaryError.ts';

// The Claude API backend without the SDK, which src/main/claude/anthropicSdk.ts puts behind `SendMessage`.

export const API_BASE_URL = 'https://api.anthropic.com';
export const API_RETRIES = 2;
/** For each attempt, answer included. */
export const API_TIMEOUT_MS = 5 * 60_000;
/** For all attempts and the waits between them. */
export const API_TOTAL_MS = 10 * 60_000;
export const DEFAULT_MODEL = 'claude-opus-5-5';
/** Lets another Claude model answer when the safety checks of the first one decline. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** False for the models known not to take `effort`: older than Opus 4.5, and than 4.6 for Sonnet and Haiku. */
function takesEffort(model: string): boolean {
  if (/^claude-(?:instant|\d)/.test(model)) return false; // claude-3-5-haiku and the like
  const name = /^claude-(opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (!name) return true;
  const version = Number(name[2]) * 100 + Number(name[3] ?? 0);
  return version >= (name[1] === 'opus' ? 405 : 406);
}

// `thinking` is left out on purpose: the model decides, and `effort` says how much.
const requestFor = (model: string, p: { system: string; user: string }) => ({
  model,
  max_tokens: 64_000,
  system: p.system,
  messages: [{ role: 'user' as const, content: p.user }],
  output_config: {
    ...(takesEffort(model) ? { effort: 'medium' as const } : {}),
    format: { type: 'json_schema' as const, schema: SUMMARY_SCHEMA },
  },
  betas: [FALLBACK_BETA],
  fallbacks: 'default' as const,
});

export type ApiRequest = ReturnType<typeof requestFor>;
export type ApiReply = {
  stop_reason: string | null;
  content: readonly { type: string; text?: string }[];
  /** The model that answered, which the fallback may have changed. */
  model?: string;
  usage?: {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  };
};
/** Throws SummaryError only. */
export type SendMessage = (request: ApiRequest, signal: AbortSignal) => Promise<ApiReply>;

/** The blocks around the answer: thinking, and the mark where another model took over. */
const PASSED_OVER = new Set(['thinking', 'redacted_thinking', 'fallback']);

function textOf(reply: ApiReply): string {
  // The stop reason first: what a declined or cut off answer holds is not a summary.
  switch (reply?.stop_reason) {
    case 'end_turn':
      break;
    case 'refusal':
      throw new SummaryError('refused');
    case 'max_tokens':
      throw new SummaryError('cut-off');
    case 'model_context_window_exceeded':
      throw new SummaryError('too-long');
    default:
      throw new SummaryError('unexpected');
  }
  if (!Array.isArray(reply.content)) throw new SummaryError('unexpected');
  let text = '';
  for (const block of reply.content) {
    if (block.type === 'text') text += block.text;
    else if (!PASSED_OVER.has(block.type)) throw new SummaryError('unexpected');
  }
  return text;
}

export function anthropicApiBackend(send: SendMessage, model = DEFAULT_MODEL): SummarizerBackend {
  return {
    async summarize(p, signal, used) {
      if (!/^claude-[a-z0-9][a-z0-9-]*$/.test(model)) throw new SummaryError('bad-model');
      const reply = await send(requestFor(model, p), signal);
      // Before the answer is checked: a refused or cut off answer was paid for too.
      const u = reply?.usage;
      const usage = u
        ? usageOf(
            reply.model ?? model,
            [u.input_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens],
            u.output_tokens,
          )
        : undefined;
      if (usage) used?.(usage);
      return acceptSummary(parseSummaryOutput(textOf(reply)));
    },
  };
}
