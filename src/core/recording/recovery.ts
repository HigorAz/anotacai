import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel, SessionMeta } from '../../shared/types.ts';
import { errorCode, realDisk, retryBusy } from './disk.ts';
import { type GapMark, readGaps } from './gaps.ts';
import { CHANNEL_FILES, readManifest } from './manifest.ts';

const MAX_TRIM = 80_000; // 5 seconds at 16 kHz

// How much of a session's audio can be used after a crash: the whole samples in each file. A difference of
// up to 5 seconds is taken as a crash between two appends, and both are trimmed to the shorter one. A larger
// one is taken as a lost channel, and each keeps its own length, as does a channel next to an empty one.
// recordedSamples is what the manifest counted, for reporting only; it is left out when there is no usable
// manifest, and gaps (gaps.ts) when there are none. Reads only; nothing on disk is changed.
export function planRecovery(meta: SessionMeta): {
  usableSamples: Record<Channel, number>;
  recordedSamples?: Record<Channel, number>;
  gaps?: GapMark[];
} {
  const usable = (channel: Channel) => Math.floor(sizeOf(join(meta.dir, CHANNEL_FILES[channel])) / 2);
  const me = usable('me');
  const others = usable('others');
  const recordedSamples = recorded(meta.dir);
  const gaps = readGaps(meta.dir);
  const trim = me > 0 && others > 0 && Math.abs(me - others) <= MAX_TRIM;
  const both = Math.min(me, others);
  return {
    usableSamples: trim ? { me: both, others: both } : { me, others },
    ...(recordedSamples && { recordedSamples }),
    ...(gaps.length > 0 && { gaps }),
  };
}

function recorded(dir: string): Record<Channel, number> | undefined {
  try {
    return retryBusy(realDisk, () => readManifest(dir, realDisk))?.samples;
  } catch {
    return undefined;
  }
}

function sizeOf(path: string): number {
  try {
    const s = statSync(path);
    return s.isFile() ? s.size : 0;
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return 0;
    throw e;
  }
}
