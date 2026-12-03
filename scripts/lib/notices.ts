// THIRD_PARTY_NOTICES.md, made from package-lock.json (the licence each installed package declares, as npm
// recorded it) and the speech models of src/core/models/catalog.ts. Only the lock's `license` field is read: a
// licence it does not give is written "to verify", never guessed.

export const TO_VERIFY = 'to verify';

type LockEntry = { version?: string; license?: unknown; dev?: boolean; optional?: boolean; link?: boolean };
export type Lock = { packages?: Record<string, LockEntry> };
export type ModelSource = { id: string; url: string };

/** Development packages whose code the build puts into the app: the runtime itself and the renderer's React. */
export const BUNDLED_DEV = new Set(['electron', 'react', 'react-dom', 'scheduler']);

/**
 * The models' licences, each read at its source. The speech model's is the one its own archive states (the
 * README inside it, read on 2026-11-28), with the credit its licence asks for. The others were read on
 * 2026-12-03 on the pages named beside them; the files the app downloads are copies converted by the sherpa-onnx
 * project (Apache-2.0). A model that is not listed here is written "to verify", never guessed.
 */
export const MODEL_LICENCES: Record<string, string> = {
  'parakeet-v3': 'CC BY 4.0 (Parakeet Ultra by Moondream, a fine-tune of NVIDIA Parakeet TDT 0.6b v3)',
  'whisper-turbo': 'MIT (Whisper large-v3-turbo by OpenAI; huggingface.co/openai/whisper-large-v3-turbo)',
  vad: 'MIT (Silero VAD by the Silero Team; the LICENSE file of github.com/snakers4/silero-vad)',
  segmentation:
    'MIT (pyannote segmentation 3.0 by pyannote; huggingface.co/pyannote/segmentation-3.0, where the original asks for a sign-in)',
  embedding:
    "Apache-2.0 (CAM++ of the 3D-Speaker project; the licence of github.com/modelscope/3D-Speaker, the model's own card was not read)",
};

function licence(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string')
    return (value as { type: string }).type;
  return TO_VERIFY;
}

type Row = { name: string; version: string; licence: string };

/** One row per package and version; nested copies of the same version are one row. */
export function packageRows(lock: Lock): { shipped: Row[]; build: Row[] } {
  const seen = new Map<string, { row: Row; shipped: boolean }>();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (path === '' || entry.link) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const version = entry.version ?? TO_VERIFY;
    const key = `${name}@${version}`;
    const shipped = entry.dev !== true || BUNDLED_DEV.has(name);
    const had = seen.get(key);
    if (had) had.shipped ||= shipped;
    else seen.set(key, { row: { name, version, licence: licence(entry.license) }, shipped });
  }
  const order = (a: Row, b: Row) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1;
  const all = [...seen.values()];
  return {
    shipped: all
      .filter((r) => r.shipped)
      .map((r) => r.row)
      .sort(order),
    build: all
      .filter((r) => !r.shipped)
      .map((r) => r.row)
      .sort(order),
  };
}

const table = (rows: Row[]) =>
  [
    '| Package | Version | Licence |',
    '|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.version} | ${r.licence} |`),
  ].join('\n');

export function renderNotices(lock: Lock, models: readonly ModelSource[]): string {
  const { shipped, build } = packageRows(lock);
  const counts = new Map<string, number>();
  for (const r of [...shipped, ...build]) counts.set(r.licence, (counts.get(r.licence) ?? 0) + 1);
  const modelRows = models.map(
    (m) => `| ${m.id} | ${m.url.slice(m.url.lastIndexOf('/') + 1)} | ${MODEL_LICENCES[m.id] ?? TO_VERIFY} |`,
  );
  return `# Third-party notices

Made by \`node scripts/third-party-notices.ts\` from \`package-lock.json\` and \`src/core/models/catalog.ts\`;
\`tests/unit/scripts/notices.test.ts\` fails when it is out of date. Each licence is the one the package
declares in its own \`package.json\`, as npm recorded it in the lock. "${TO_VERIFY}" means the lock does
not give it (for a package), or no file in this repository states it (for a model and for Electron's own
parts).

## Speech models

Not part of the repository or the app: the app downloads them on first use from the sherpa-onnx releases on
GitHub (the addresses and digests are in \`src/core/models/catalog.ts\`) and keeps them on the computer.

| Model | File | Licence |
|---|---|---|
${modelRows.join('\n')}

## Data in the source

| File | What | Licence |
|---|---|---|
| src/core/calendar/windowsZones.ts | Windows zone names from windowsZones.xml of Unicode CLDR 48 | Unicode License (as the file says) |
| src/core/meetingFile/lookAlike.ts | Characters that look alike, from confusables.txt of Unicode 18.0.0 (UTS #39) | Unicode License v3 (as the file says; unicode.org/license.txt) |

## Packages in the app

The production dependencies and everything they pull in, the Electron runtime, and React with React DOM and
scheduler, which the build puts into the windows' code. Electron carries the licences of Chromium, Node and
the other parts inside it in its own files: ${TO_VERIFY} in the built app.

${table(shipped)}

## Packages used to build and test only

Not in the app.

${table(build)}

## Licences counted

${[...counts.entries()]
  .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  .map(([l, n]) => `- ${l}: ${n}`)
  .join('\n')}
`;
}
