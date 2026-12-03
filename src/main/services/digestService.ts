import { join } from 'node:path';
import { createDigestRunner, heldMeeting } from '../../core/claude/digestRunner.ts';
import type { IndexKeeper } from '../../core/meetingFile/indexKeeper.ts';
import { savedRuleFacts } from '../../core/meetingFile/live.ts';
import { isHeld, isOwnerKept } from '../../core/recording/sessionDir.ts';
import { matchRules } from '../../core/rules/rules.ts';
import type { Settings } from '../../core/settings/schema.ts';
import type { CalendarEvent, Rule } from '../../shared/types.ts';

// The daily digest in the app: core/claude/digestRunner.ts decides when and what; this gives it the zone, the
// settings and the index, and tells the owner of a daily note that is left as it is. Logs hold codes only.

export type DigestParts = {
  settings: () => Settings;
  folders: () => { meetings: string; daily: string; makeDaily: boolean };
  keeper: IndexKeeper;
  /** The recording sessions in app data, whose holds keep a meeting out of the digest. */
  sessionsRoot: string;
  /** The events the calendar gave: the rules see the one of a meeting while it is known. */
  events: () => CalendarEvent[];
  /** Shows the owner a message about a daily note. */
  tell: (message: string) => void;
};

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function startDigest(parts: DigestParts) {
  const runner = createDigestRunner({
    settings: () => {
      const { meetings, daily, makeDaily } = parts.folders();
      return {
        on: parts.settings().digest,
        dailyFolder: daily,
        createFolder: makeDaily,
        meetingsFolder: meetings,
      };
    },
    zone,
    index: (folder) => parts.keeper.get(folder),
    held: (meeting) =>
      heldMeeting(meeting, {
        sessionHeld: (id) => isHeld(join(parts.sessionsRoot, id)),
        facts: (id) => savedRuleFacts(parts.sessionsRoot, id),
        ownerKept: (id) => isOwnerKept(join(parts.sessionsRoot, id)),
        decide(ev) {
          const { rules, gongAddress, ownDomains } = parts.settings();
          const known = parts.events().find((e) => e.id === meeting.calendar_event_id);
          return matchRules(known ?? ev, rules as Rule[], gongAddress, ownDomains);
        },
      }),
    tell: parts.tell,
    log: (line) => console.info(line),
  });
  return {
    /** At every display tick. */
    tick(now: Date): void {
      void runner.tick(now);
    },
    /** A meeting file was finished. `start` is when that meeting started. */
    meetingFinished(now: Date, start?: string): Promise<void> {
      return runner.meetingFinished(now, start);
    },
  };
}
