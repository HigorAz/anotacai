import type { Language } from '../../core/recording/language.ts';
import type { RecordingService, StartRequest } from '../../core/recording/service.ts';
import { VIDEO_TITLE, type VideoFacts } from '../../core/recording/videoFacts.ts';
import type { CalendarEvent } from '../../shared/types.ts';

// The port the windows' record buttons call ("Rec", "Join and record", the ad hoc card), and the tray's stop,
// pause and resume. The windows lane defines RecordingControl as available() and start(); this is the
// implementation, in a file of its own so that the two branches meet only in app.ts. Results are codes.

export type RecordingControl = {
  available(): boolean;
  start(eventId?: string, language?: Language): Promise<{ ok: boolean; code?: string }>;
};

export type AppRecordingControl = RecordingControl & {
  stop(): boolean;
  pause(): boolean;
  resume(): ReturnType<RecordingService['resume']>;
  togglePause(): void;
  toggleRecord(): Promise<{ ok: boolean; code?: string }>;
  toggleVideo(): Promise<{ ok: boolean; code?: string }>;
};

export const ADHOC_TITLE = 'Ad hoc meeting';

export function createRecordingControl(deps: {
  supported(): boolean;
  /** Merged, with the copies the rules need (CalendarService.events). */
  events(): CalendarEvent[];
  service: Pick<RecordingService, 'start' | 'stop' | 'pause' | 'resume' | 'shown'>;
  /** What is in front as the video key is pressed (videoFacts.ts); none where it cannot be read. */
  front?: () => Promise<VideoFacts>;
  /** The main language a recording of this meeting, or of none, starts with when nobody chose one. */
  language?: (event: CalendarEvent | undefined) => Language;
}): AppRecordingControl {
  let video: string | undefined; // the session the video key started
  const languageOf = (event: CalendarEvent | undefined, chosen: Language | undefined) => {
    const language = chosen ?? deps.language?.(event);
    return language === undefined ? {} : { language };
  };
  function request(eventId: string | undefined, chosen: Language | undefined): StartRequest | undefined {
    if (eventId === undefined)
      return { title: ADHOC_TITLE, source: 'adhoc', ...languageOf(undefined, chosen) };
    const event = deps.events().find((e) => e.id === eventId);
    if (!event) return undefined;
    return {
      title: event.title,
      source: 'calendar',
      eventId: event.id,
      ...(event.end !== undefined && { scheduledEnd: event.end }),
      event,
      ...languageOf(event, chosen),
    };
  }

  async function start(eventId?: string, language?: Language): Promise<{ ok: boolean; code?: string }> {
    if (!deps.supported()) return { ok: false, code: 'unavailable' };
    const asked = request(eventId, language);
    if (!asked) return { ok: false, code: 'unknown-event' };
    try {
      const result = await deps.service.start(asked);
      return result.ok ? { ok: true } : { ok: false, code: result.reason };
    } catch {
      return { ok: false, code: 'failed' };
    }
  }

  return {
    available: () => deps.supported(),
    start,
    async toggleVideo() {
      const { state, sessionId } = deps.service.shown();
      if (state === 'stopping') return { ok: false, code: 'stopping' };
      if (state !== 'idle') {
        if (sessionId === undefined || sessionId !== video) return { ok: false, code: 'busy' };
        deps.service.stop();
        return { ok: true };
      }
      if (!deps.supported()) return { ok: false, code: 'unavailable' };
      const facts = deps.front
        ? await deps.front().catch(() => ({ title: VIDEO_TITLE }))
        : { title: VIDEO_TITLE };
      try {
        const result = await deps.service.start({
          ...facts,
          source: 'adhoc',
          channels: ['others'],
          ...languageOf(undefined, undefined),
        });
        if (!result.ok) return { ok: false, code: result.reason };
        video = result.sessionId;
        return { ok: true };
      } catch {
        return { ok: false, code: 'failed' };
      }
    },
    async toggleRecord() {
      const { state } = deps.service.shown();
      if (state === 'idle') return start();
      if (state === 'stopping') return { ok: false, code: 'stopping' };
      deps.service.stop();
      return { ok: true };
    },
    stop: () => deps.service.stop(),
    pause: () => deps.service.pause(),
    resume: () => deps.service.resume(),
    togglePause() {
      const { state } = deps.service.shown();
      if (state === 'recording') deps.service.pause();
      else if (state === 'paused') deps.service.resume();
    },
  };
}
