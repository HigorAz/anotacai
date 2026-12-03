import { expect, test } from 'vitest';
import {
  type ApiReply,
  type ApiRequest,
  anthropicApiBackend,
} from '../../../../src/core/claude/backends/anthropicApi.ts';
import type { Usage } from '../../../../src/core/claude/summarizer.ts';
import { SummaryError } from '../../../../src/core/claude/summaryError.ts';
import { codeOf, GOOD } from './support.ts';

const text = (t: string) => ({ type: 'text', text: t });
const answer = JSON.stringify(GOOD);
const p = { system: 'SYSTEM', user: 'USER' };
const signal = new AbortController().signal;
const reply = (r: Partial<ApiReply>) => async (): Promise<ApiReply> => ({
  stop_reason: 'end_turn',
  content: [text(answer)],
  ...r,
});

test('the request is exactly this', async () => {
  const sent: [ApiRequest, AbortSignal][] = [];
  const backend = anthropicApiBackend(async (r, s) => {
    sent.push([r, s]);
    return reply({})();
  });
  expect(await backend.summarize(p, signal)).toEqual(GOOD);
  expect(sent).toEqual([
    [
      {
        model: 'claude-opus-5-5',
        max_tokens: 64_000,
        system: 'SYSTEM',
        messages: [{ role: 'user', content: 'USER' }],
        output_config: {
          effort: 'medium',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: { summary: { type: 'string' }, actionItems: { type: 'string' } },
              required: ['summary', 'actionItems'],
              additionalProperties: false,
            },
          },
        },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      signal,
    ],
  ]);
});

test('the model is a setting, and an odd one is refused before anything is sent', async () => {
  const models: unknown[] = [];
  const send = async (r: ApiRequest) => {
    models.push(r.model);
    return reply({})();
  };
  await anthropicApiBackend(send, 'claude-sonnet-5-5').summarize(p, signal);
  for (const bad of ['', ' ', 'gpt-4', 'claude-x\nInjected: 1', '../claude-x', 'claude-']) {
    expect(await codeOf(() => anthropicApiBackend(send, bad).summarize(p, signal)), bad).toBe('bad-model');
  }
  expect(models).toEqual(['claude-sonnet-5-5']);
});

test.each([
  ['refusal', 'refused'],
  ['max_tokens', 'cut-off'],
  ['model_context_window_exceeded', 'too-long'],
  ['tool_use', 'unexpected'],
  ['pause_turn', 'unexpected'],
  ['stop_sequence', 'unexpected'],
  ['compaction', 'unexpected'],
  ['something_new', 'unexpected'],
  [null, 'unexpected'],
])('the stop reason %s comes before the content', async (stop_reason, code) => {
  expect(await codeOf(() => anthropicApiBackend(reply({ stop_reason })).summarize(p, signal))).toBe(code);
});

test('thinking and fallback blocks are skipped and text is read in order', async () => {
  const content = [
    { type: 'thinking', thinking: '{"no":1}' },
    { type: 'fallback' },
    text(answer.slice(0, 9)),
    { type: 'redacted_thinking' },
    text(answer.slice(9)),
  ];
  expect(await anthropicApiBackend(reply({ content })).summarize(p, signal)).toEqual(GOOD);
});

test('a block nobody asked for is an error', async () => {
  for (const type of ['tool_use', 'server_tool_use', 'brand_new']) {
    const content = [{ type }, text(answer)];
    expect(await codeOf(() => anthropicApiBackend(reply({ content })).summarize(p, signal))).toBe(
      'unexpected',
    );
  }
});

test('text that is not the two strings is rejected', async () => {
  for (const content of [
    [],
    [text('')],
    [text('x')],
    [text(answer), text(answer)],
    [text('{"summary":"x"}')],
  ]) {
    expect(await codeOf(() => anthropicApiBackend(reply({ content })).summarize(p, signal))).toBe(
      'bad-output',
    );
  }
});

test('a typed error passes through', async () => {
  const send = async () => Promise.reject(new SummaryError('rate-limit'));
  expect(await codeOf(() => anthropicApiBackend(send).summarize(p, signal))).toBe('rate-limit');
});

test('a malformed reply is an error', async () => {
  for (const bad of [
    undefined,
    null,
    {},
    { stop_reason: 'end_turn' },
    { stop_reason: 'end_turn', content: 'x' },
  ]) {
    const send = async () => bad as unknown as ApiReply;
    expect(await codeOf(() => anthropicApiBackend(send).summarize(p, signal))).toBe('unexpected');
  }
});

test.each([
  ['claude-opus-5-5', true],
  ['claude-sonnet-5-5', true],
  ['claude-haiku-5-5', true],
  ['claude-fable-5-2', true],
  ['claude-opus-4-5', true],
  ['claude-opus-4-5-20251101', true],
  ['claude-opus-5', true],
  ['claude-sonnet-4-6', true],
  ['claude-opus-4-1', false],
  ['claude-opus-4-20250514', false],
  ['claude-sonnet-4-5', false],
  ['claude-sonnet-4-5-20250929', false],
  ['claude-haiku-4-5', false],
  ['claude-haiku-4-5-20251001', false],
  ['claude-3-5-haiku-20241022', false],
  ['claude-3-opus-20240229', false],
  ['claude-instant-1', false],
  ['claude-new-name', true],
])('%s gets an effort: %s', async (model, has) => {
  const sent: ApiRequest[] = [];
  const send = async (r: ApiRequest) => {
    sent.push(r);
    return reply({})();
  };
  await anthropicApiBackend(send, model).summarize(p, signal);
  expect('effort' in (sent[0]?.output_config ?? {})).toBe(has);
  expect(sent[0]?.output_config.format.type).toBe('json_schema');
});

test('what the call used is told before the answer is checked, with the model that answered', async () => {
  const used: Usage[] = [];
  const usage = {
    input_tokens: 5,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: 2,
    output_tokens: 7,
  };
  const tell = (u: Usage) => used.push(u);
  await anthropicApiBackend(reply({ usage, model: 'claude-sonnet-5' })).summarize(p, signal, tell);
  expect(
    await codeOf(() =>
      anthropicApiBackend(reply({ usage, stop_reason: 'refusal' })).summarize(p, signal, tell),
    ),
  ).toBe('refused');
  await anthropicApiBackend(reply({})).summarize(p, signal, tell);
  expect(used).toEqual([
    { model: 'claude-sonnet-5', inputTokens: 7, outputTokens: 7 },
    { model: 'claude-opus-5-5', inputTokens: 7, outputTokens: 7 },
  ]);
});
