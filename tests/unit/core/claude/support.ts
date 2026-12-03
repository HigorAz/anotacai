import { Parser } from 'commonmark';
import type { SummaryPromptInput, SummaryText } from '../../../../src/core/claude/prompt.ts';
import type { SummarizerBackend, Usage } from '../../../../src/core/claude/summarizer.ts';

/** mulberry32: the same numbers on every machine. */
export function random(seed: number): { int: (max: number) => number; pick: <T>(list: readonly T[]) => T } {
  let a = seed >>> 0;
  const int = (max: number): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
  return { int, pick: (list) => list[int(list.length)] as (typeof list)[number] };
}

export const CODE = '0123456789abcdef0123456789abcdef';
export const newCode = (): string => CODE;

export function input(change: Partial<SummaryPromptInput> = {}): SummaryPromptInput {
  return {
    front: {
      id: 'm1',
      title: 'Weekly plan',
      start: '2026-11-20T10:00:00-03:00',
      source: 'calendar',
      organizer: { name: 'Ana Souza', email: 'ana@example.com' },
      attendees: [{ name: 'Ana Souza' }, { email: 'bruno@example.com' }],
      join_url: 'https://meet.example.com/secret-room',
      languages: ['en'],
      speakers: ['Me', 'Others'],
      summary: 'pending',
    },
    notes: 'decide the launch date',
    transcript: '[10:00:01] Me: hello\n[10:00:04] Others: good morning',
    vocabulary: ['Anotaçaí', 'Parakeet'],
    language: 'en',
    ...change,
  };
}

export const GOOD: SummaryText = { summary: 'We talked.', actionItems: '- [ ] Send the plan (Me)' };

type Call = { system: string; user: string };
/** `usage`: what each call says it used, before it answers, as the real backends do. */
export function fakeBackend(
  answer: (p: Call, n: number, signal: AbortSignal) => SummaryText | Promise<SummaryText> = () => GOOD,
  usage?: (n: number) => Usage,
): SummarizerBackend & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    summarize: async (p, signal, used) => {
      calls.push(p);
      if (usage) used?.(usage(calls.length));
      return answer(p, calls.length, signal);
    },
  };
}

/** The blocks of a prompt as a reader that only trusts the code would see them. */
export function blocks(user: string, code = CODE): Record<string, string> {
  const marks = [...user.matchAll(new RegExp(`<<<${code} (BEGIN|END) ([A-Z0-9 ]+)>>>`, 'g'))];
  const out: Record<string, string> = {};
  for (let i = 0; i < marks.length; i += 2) {
    const [open, close] = [marks[i], marks[i + 1]];
    if (open?.[1] !== 'BEGIN' || close?.[1] !== 'END' || open[2] !== close[2]) throw new Error('unbalanced');
    const name = open[2] as string;
    if (name in out) throw new Error('twice');
    out[name] = user.slice(open.index + open[0].length + 1, close.index - 1);
  }
  return out;
}

/** The code the thrown SummaryError has, or a description of what happened instead. */
export async function codeOf(work: () => unknown): Promise<string> {
  try {
    await work();
    return 'no error';
  } catch (e) {
    return (e as { code?: string }).code ?? `other: ${e}`;
  }
}

/** What a Markdown reader makes of a text. */
export function parsed(markdown: string): {
  html: string[];
  images: number;
  headings: number[];
  links: string[];
  code: number;
  spans: string[];
} {
  const out = {
    html: [] as string[],
    images: 0,
    headings: [] as number[],
    links: [] as string[],
    code: 0,
    spans: [] as string[],
  };
  const walker = new Parser().parse(markdown).walker();
  for (let e = walker.next(); e; e = walker.next()) {
    const { node } = e;
    if (!e.entering) continue;
    if (node.type.startsWith('html')) out.html.push(node.literal ?? '');
    else if (node.type === 'image') out.images++;
    else if (node.type === 'code_block') out.code++;
    else if (node.type === 'code') out.spans.push(node.literal ?? '');
    else if (node.type === 'heading') out.headings.push(node.level);
    else if (node.type === 'link') out.links.push(node.destination ?? '');
  }
  return out;
}
