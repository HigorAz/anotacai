import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { BRAND_SLUG } from '../src/shared/brand.ts';

// The MCP server as one file, run by Node from outside the asar: the app's own binary cannot run as Node (its
// fuses), and Node cannot read inside an asar. electron-builder.yml copies it to resources/mcp.

export const MCP_BUNDLE_DIR = 'out-mcp';
export const MCP_BUNDLE_FILE = `${BRAND_SLUG}-mcp.mjs`;

/** Builds src/mcp/server.ts with everything it imports into `outDir`, and answers with the file. */
export async function bundleMcp(outDir: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    ssr: { noExternal: true },
    build: {
      ssr: resolve('src/mcp/server.ts'),
      outDir,
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      rollupOptions: { output: { entryFileNames: MCP_BUNDLE_FILE, codeSplitting: false } },
    },
  });
  return realpathSync(join(outDir, MCP_BUNDLE_FILE));
}
