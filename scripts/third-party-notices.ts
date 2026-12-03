// `node scripts/third-party-notices.ts`: writes THIRD_PARTY_NOTICES.md (scripts/lib/notices.ts says from what).
import { readFileSync, writeFileSync } from 'node:fs';
import { MODEL_IDS, MODELS } from '../src/core/models/catalog.ts';
import { isMain } from './is-main.ts';
import { renderNotices } from './lib/notices.ts';

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.md';

export function currentNotices(): string {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  return renderNotices(
    lock,
    MODEL_IDS.map((id) => ({ id, url: MODELS[id].url })),
  );
}

if (isMain(import.meta.url)) writeFileSync(NOTICES_FILE, currentNotices());
