import { InMemoryTransport } from '@modelcontextprotocol/server';
import { makeServer } from '../../../src/mcp/protocol.ts';
import { createTools, type ToolsOptions } from '../../../src/mcp/tools.ts';

export type Reply = { result?: Record<string, unknown>; error?: { code: number; message: string } };
export type Called = { text: string; isError: boolean };
export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type Client = {
  request: (method: string, params?: unknown) => Promise<Reply>;
  /** A result of one text, which is what each tool answers unless images are asked for. */
  call: (name: string, args?: unknown) => Promise<Called>;
  /** All the content of a result, as it came. */
  content: (name: string, args?: unknown) => Promise<{ content: Content[]; isError: boolean }>;
  close: () => Promise<void>;
};
type Message = { id?: number } & Reply;

/** What a client sends and gets, over anything that carries messages. */
export function clientOver(send: (message: unknown) => void): {
  receive: (message: Message) => void;
  /** Ends every request that waits. */
  fail: (why: string) => void;
  client: Omit<Client, 'close'>;
} {
  let last = 0;
  const waiting = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();
  let failed: Error | undefined;
  const request: Client['request'] = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (failed) throw failed;
      const id = ++last;
      waiting.set(id, { resolve, reject });
      send({ jsonrpc: '2.0', id, method, params });
    });
  return {
    receive: (message) => {
      if (message.id === undefined) return;
      waiting.get(message.id)?.resolve(message);
      waiting.delete(message.id);
    },
    fail: (why) => {
      failed = new Error(why);
      for (const { reject } of waiting.values()) reject(failed);
    },
    client: {
      request,
      call: async (name, args = {}) => {
        const { result, error } = await request('tools/call', { name, arguments: args });
        if (!result) throw new Error(`protocol error: ${error?.message}`);
        const [first, ...more] = result.content as { type: string; text: string }[];
        if (first?.type !== 'text' || more.length > 0) throw new Error('not one text');
        return { text: first.text, isError: result.isError === true };
      },
      content: async (name, args = {}) => {
        const { result, error } = await request('tools/call', { name, arguments: args });
        if (!result) throw new Error(`protocol error: ${error?.message}`);
        return { content: result.content as Content[], isError: result.isError === true };
      },
    },
  };
}

export const HELLO = {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
};

/** A client in the same process as the server. */
export async function connect(options: Partial<ToolsOptions> & { folder: string }): Promise<Client> {
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  const server = makeServer(createTools({ now: () => new Date('2026-11-24T18:00:00Z'), ...options }));
  const { receive, client } = clientOver((message) => void mine.send(message as never));
  mine.onmessage = (message) => receive(message as Message);
  await mine.start();
  await server.connect(theirs);
  await client.request('initialize', HELLO);
  return { ...client, close: () => server.close() };
}

/** The text between the two delimiters of a result, and what is around it. */
export function blockOf(text: string): { token: string; inside: string; outside: string } {
  const open = /^<meeting-content-([0-9a-f]{32})>$/m.exec(text);
  if (!open) return { token: '', inside: '', outside: text };
  const token = open[1] ?? '';
  const close = `</meeting-content-${token}>`;
  const from = open.index + open[0].length + 1;
  const to = text.indexOf(close, from);
  if (to === -1 || text.indexOf(token, to + close.length) !== -1) throw new Error('the block is broken');
  return {
    token,
    inside: text.slice(from, to),
    outside: text.slice(0, open.index) + text.slice(to + close.length),
  };
}
