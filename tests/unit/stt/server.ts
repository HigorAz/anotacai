import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Asset = {
  body: Buffer;
  etag?: string | null; // null sends none
  range?: 'honour' | 'ignore' | 'wrong-start' | 'wrong-total' | 'wrong-end' | 'refuse' | 'no-if-range';
  status?: number;
  redirect?: string; // where github.com sends the reader; the release storage by default
  extra?: Buffer; // sent after the bytes the answer announces
  length?: number | null; // the Content-Length sent; null sends none
  hangAfter?: number; // bytes sent before the server goes quiet
  pauseMs?: number; // sends the body in 20 pieces with a pause between them
  hold?: Promise<void>; // waits before answering
};
export type Request = { address: string; range?: string | undefined; ifRange?: string | undefined };

/**
 * A server on this machine that plays github.com and its release storage. `fetch` sends every address there, so
 * the code under test sees only the real https addresses.
 */
export async function releaseServer(assets: Record<string, Asset>) {
  const requests: Request[] = [];
  const open = new Set<ServerResponse>();
  const server = createServer(async (req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    const [, host = '', ...rest] = new URL(req.url ?? '', 'http://local').pathname.split('/');
    const name = rest.at(-1) ?? '';
    const { range, 'if-range': ifRange } = req.headers;
    requests.push({ address: `${host}/${name}`, range, ifRange: ifRange?.toString() });
    const asset = assets[name];
    if (!asset) return res.writeHead(404).end();
    await asset.hold;
    if (host === 'github.com') {
      const location = asset.redirect ?? `https://release-assets.githubusercontent.com/1/${name}?sig=secret`;
      return res.writeHead(302, { location }).end();
    }
    if (asset.status !== undefined) return res.writeHead(asset.status).end('an error page');
    const etag = asset.etag === undefined ? '"v1"' : asset.etag;
    const headers: Record<string, string> = etag === null ? {} : { etag };
    let body = asset.body;
    let status = 200;
    const start = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? Number.NaN);
    const mode = asset.range ?? 'honour';
    if (!Number.isNaN(start) && mode === 'refuse') return res.writeHead(416).end();
    if (!Number.isNaN(start) && mode !== 'ignore' && (ifRange === etag || mode === 'no-if-range')) {
      const from = mode === 'wrong-start' ? start - 1 : start;
      const total = body.length + (mode === 'wrong-total' ? 1 : 0);
      const end = body.length - (mode === 'wrong-end' ? 2 : 1);
      headers['content-range'] = `bytes ${from}-${end}/${total}`;
      body = body.subarray(from, end + 1);
      status = 206;
    }
    if (asset.extra) body = Buffer.concat([body, asset.extra]);
    if (asset.length !== null) headers['content-length'] = String(asset.length ?? body.length);
    res.writeHead(status, headers);
    if (asset.hangAfter !== undefined) {
      res.flushHeaders();
      res.write(body.subarray(0, asset.hangAfter));
      return;
    }
    if (asset.pauseMs !== undefined) {
      const step = Math.ceil(body.length / 20);
      for (let i = 0; i < body.length && !res.destroyed; i += step) {
        res.write(body.subarray(i, i + step));
        await new Promise((done) => setTimeout(done, asset.pauseMs));
      }
      return res.end();
    }
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    open,
    /** Ranges asked of the storage, in order; undefined for the whole file. */
    ranges: () => requests.filter((r) => !r.address.startsWith('github.com/')).map((r) => r.range),
    fetch: ((address, init) => {
      const url = new URL(String(address));
      return fetch(`http://127.0.0.1:${port}/${url.host}${url.pathname}`, init);
    }) as typeof fetch,
    /** Breaks every connection. */
    cut() {
      for (const res of open) res.destroy();
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
