import { homedir } from 'node:os';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { buildCommit } from './scripts/build-commit.ts';
import { googleClientOf } from './scripts/lib/googleClient.ts';
import { bundleMcp, MCP_BUNDLE_DIR } from './scripts/mcp-bundle.ts';

// Set by scripts/dist.ts for the test build only. It has its own folder, so a plain electron-builder run, which
// packages `out`, can never ship test code.
const E2E = process.env.ANOTACAI_BUILD_E2E === '1';
const OUT = E2E ? 'out-e2e' : 'out';

export default defineConfig({
  main: {
    define: {
      // The commit shown in the app; scripts/dist.ts puts the same in the macOS Info.plist.
      __COMMIT__: JSON.stringify(buildCommit()),
      // Off, the bundler drops the test hooks.
      __E2E__: JSON.stringify(E2E),
      // The client of Google for the sign-in with one click, given by whoever builds and never in the
      // repository (scripts/lib/googleClient.ts). The test build has none: its Google is a server of the test.
      __GOOGLE_CLIENT__: JSON.stringify(
        E2E ? { clientId: '', clientSecret: '' } : googleClientOf(process.env, homedir()),
      ),
    },
    plugins: [
      // The MCP server, a file of its own outside the asar (scripts/mcp-bundle.ts). The same for both builds.
      {
        name: 'anotacai-mcp',
        apply: 'build',
        closeBundle: async () => void (await bundleMcp(MCP_BUNDLE_DIR)),
      },
    ],
    build: {
      outDir: `${OUT}/main`,
      rollupOptions: {
        // Workers are files of their own, which the main process starts by their names: feedWorker for the
        // calendar feeds, stt for the transcription.
        input: {
          index: 'src/main/index.ts',
          feedWorker: 'src/main/services/feedWorker.ts',
          stt: 'src/stt/worker.ts',
          modelWorker: 'src/stt/modelWorker.ts',
          // The test build's transcription with a fake recognizer (src/stt/fakeWorker.ts). Never in the app that ships.
          ...(E2E && { sttFake: 'src/stt/fakeWorker.ts' }),
        },
      },
    },
  },
  // A sandboxed preload must be CommonJS.
  preload: {
    build: {
      outDir: `${OUT}/preload`,
      rollupOptions: {
        input: {
          index: 'src/preload/index.ts',
          capture: 'src/preload/capture.ts',
          decode: 'src/preload/decode.ts',
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  // One page per window. Each loads from the app's own files only: see src/core/windows.ts. capture: the hidden
  // capture window and its AudioWorklet; decode: the hidden window that decodes an imported file.
  renderer: {
    // Off, the bundler drops the test tones of the capture page.
    define: { __E2E__: JSON.stringify(E2E) },
    root: 'src/renderer',
    base: './',
    plugins: [react()],
    build: {
      outDir: `${OUT}/renderer`,
      rollupOptions: {
        input: Object.fromEntries(
          [
            'popover',
            'card',
            'alert',
            'settings',
            'firstrun',
            'live',
            'pill',
            'name',
            'dictation',
            'ask',
            'capture',
            'decode',
          ].map((kind) => [kind, resolve('src/renderer', kind, 'index.html')]),
        ),
      },
    },
  },
});
