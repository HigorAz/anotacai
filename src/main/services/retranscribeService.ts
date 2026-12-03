import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CHANNEL_FILES } from '../../core/recording/manifest.ts';
import { scanSessions } from '../../core/recording/sessionDir.ts';
import type { ModelName } from '../../core/stt/engine.ts';
import { JOURNAL, readJournal } from '../../core/stt/journal.ts';
import type { ServiceEvent, SttService } from '../../core/stt/service.ts';
import type { Phrase, SessionMeta } from '../../shared/types.ts';

// Transcribes a meeting again from its kept audio, with the other model when it is installed. A transcription
// service of its own (its own process, loaded with that model) works into a journal in the session's REDO folder,
// so the journal of the meeting stays as it is until the new transcript is in the meeting file. That file is
// written by the one finish path (core/meetingFile/live.ts), which replaces the Transcript section and the keys it
// owns and keeps everything the owner wrote. Then the new journal takes the old one's place. One at a time.
// Nothing here imports Electron; notices and logs hold no title.

export const REDO = 'redo';
export const RETRANSCRIBE_FAILED =
  'The meeting could not be transcribed again. Its meeting file and transcript are as they were.';
export const RETRANSCRIBE_NO_AUDIO =
  "This meeting's audio is no longer kept, so it cannot be transcribed again. Its meeting file is as it was.";
export const RETRANSCRIBE_NOTHING =
  'Transcribing again heard nothing in the kept audio, so the meeting file is as it was.';
const OFFERED = 10;

type Offered = Pick<SessionMeta, 'sessionId' | 'dir' | 'title' | 'startedAt'>;

/** Meetings that can be transcribed again: transcribed, not held, with audio still kept. Newest first. */
export function retranscribable(root: string): Offered[] {
  return scanSessions(root)
    .sessions.filter((s) => s.finished && s.transcribed && !s.held && hasAudio(s.dir))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, OFFERED)
    .map(({ sessionId, dir, title, startedAt }) => ({ sessionId, dir, title, startedAt }));
}

function hasAudio(dir: string): boolean {
  return Object.values(CHANNEL_FILES).some(
    (f) => (statSync(join(dir, f), { throwIfNoEntry: false })?.size ?? 0) > 0,
  );
}

export type RetranscribeDeps = {
  /** A transcription service whose journal of a session is in its REDO folder. */
  createStt(model: ModelName, emit: (e: ServiceEvent) => void): Pick<SttService, 'load' | 'catchUp' | 'stop'>;
  /** The other model when it is installed, otherwise the one there is. */
  model(): ModelName;
  /** The finish path of meeting files: true once the file (or its copy in app data) is on disk. */
  finish(sessionId: string, dir: string, phrases: Phrase[]): Promise<boolean>;
  notify(text: string): void;
  /** What runs changed, for the tray. */
  changed(): void;
  log(line: string): void;
};

export function createRetranscribe(deps: RetranscribeDeps) {
  let current: { sessionId: string; dir: string; stt: Pick<SttService, 'stop'> } | undefined;

  /** The old journal waits in REDO while the file is written; it comes back only if that fails. */
  const PREVIOUS = 'previous.jsonl';

  function end(outcome: 'done' | 'failed' | 'nothing'): void {
    const job = current;
    if (!job) return;
    current = undefined;
    job.stt.stop();
    rmSync(join(job.dir, REDO), { recursive: true, force: true });
    deps.log(`re-transcribe: ${outcome}`);
    if (outcome !== 'done') deps.notify(outcome === 'nothing' ? RETRANSCRIBE_NOTHING : RETRANSCRIBE_FAILED);
    deps.changed();
  }

  // The new journal goes in place before the file is written, so a crash after that never brings the old one back.
  async function swapAndFinish(sessionId: string, dir: string, phrases: Phrase[]): Promise<void> {
    const redo = join(dir, REDO);
    const main = join(dir, JOURNAL);
    let hadOld = false;
    try {
      hadOld = existsSync(main);
      if (hadOld) renameSync(main, join(redo, PREVIOUS));
      renameSync(join(redo, JOURNAL), main);
    } catch {
      restore(dir);
      return end('failed');
    }
    const ok = await deps.finish(sessionId, dir, phrases).catch(() => false);
    if (!ok) {
      try {
        if (hadOld) renameSync(join(redo, PREVIOUS), main);
      } catch {
        // the new journal stays; the file still shows the old transcript
      }
      return end('failed');
    }
    end('done');
  }

  /** What a crash in the middle of the swap left: the journal is put back whole, the new one if it was in place. */
  function restore(dir: string): void {
    const redo = join(dir, REDO);
    const main = join(dir, JOURNAL);
    if (existsSync(main) || !existsSync(join(redo, PREVIOUS))) return;
    try {
      renameSync(existsSync(join(redo, JOURNAL)) ? join(redo, JOURNAL) : join(redo, PREVIOUS), main);
    } catch {
      // left for the next launch
    }
  }

  const hadPhrases = (dir: string): boolean => {
    try {
      return readJournal(dir).some((p) => p.text.trim() !== '');
    } catch {
      return false;
    }
  };

  return {
    start(sessionId: string, dir: string): 'started' | 'busy' | 'failed' {
      if (current) return 'busy';
      if (!hasAudio(dir)) {
        deps.log('re-transcribe: no audio');
        deps.notify(RETRANSCRIBE_NO_AUDIO);
        return 'failed';
      }
      const redo = join(dir, REDO);
      try {
        rmSync(redo, { recursive: true, force: true });
        mkdirSync(redo, { mode: 0o700 });
      } catch {
        deps.notify(RETRANSCRIBE_FAILED);
        return 'failed';
      }
      const model = deps.model();
      const stt = deps.createStt(model, (e) => {
        if (current?.stt !== stt) return;
        if (e.type === 'model' && e.state === 'failed') return end('failed');
        if (!('sessionId' in e) || e.sessionId !== sessionId) return;
        if (e.type === 'failed') return end('failed');
        if (e.type !== 'done') return;
        // A redo that heard nothing where the transcript had words says more of the audio than of the meeting.
        if (!e.phrases.some((p) => p.text.trim() !== '') && hadPhrases(dir)) return end('nothing');
        void swapAndFinish(sessionId, dir, e.phrases);
      });
      current = { sessionId, dir, stt };
      deps.log(`re-transcribe: started ${model}`);
      deps.changed();
      if (stt.catchUp({ sessionId, dir }) !== 'started') {
        end('failed');
        return 'failed';
      }
      stt.load(model);
      return 'started';
    },
    running: (): string[] => (current ? [current.sessionId] : []),
    /** At launch: what a crash left of a re-transcription. The meeting's own journal was never touched. */
    clearLeftovers(root: string): void {
      for (const s of scanSessions(root).sessions) {
        try {
          if (!readdirSync(s.dir).includes(REDO)) continue;
          restore(s.dir);
          rmSync(join(s.dir, REDO), { recursive: true, force: true });
        } catch {
          // tried again at the next launch
        }
      }
    },
  };
}
