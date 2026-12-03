import { join } from 'node:path';
import { shell } from 'electron';
import { agendaEvents } from '../../core/calendar/agenda.ts';
import {
  type BriefRunnerDeps,
  briefToOpen,
  createBriefRunner,
  ownerAddresses,
} from '../../core/claude/briefRunner.ts';
import type { IndexKeeper } from '../../core/meetingFile/indexKeeper.ts';
import { matchRules } from '../../core/rules/rules.ts';
import type { Settings } from '../../core/settings/schema.ts';
import type { Agenda, CalendarEvent, Rule } from '../../shared/types.ts';

// The pre-meeting brief in the app: core/claude/briefRunner.ts decides when and what; this gives it the clock,
// the zone, the settings and the index, and opens a brief for the card. Logs hold codes only.

export type BriefParts = {
  settings: () => Settings;
  meetingsFolder: () => string;
  /** Every event the calendar gave, for the addresses of the owner. */
  events: () => CalendarEvent[];
  keeper: IndexKeeper;
  /** A brief is there that the card can link. */
  changed: () => void;
  /** Claude's paragraph and the past notes it never sees (summaryService.ts). */
  synthesize?: BriefRunnerDeps['synthesize'];
  heldNote?: BriefRunnerDeps['heldNote'];
};

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function startBriefs(parts: BriefParts) {
  const runner = createBriefRunner({
    settings: () => {
      const s = parts.settings();
      return { on: s.briefs, leadMin: s.briefLeadMin, meetingsFolder: parts.meetingsFolder() };
    },
    zone,
    owner: () => ownerAddresses(parts.events()),
    decide: (ev) => {
      const s = parts.settings();
      return matchRules(ev, s.rules as Rule[], s.gongAddress, s.ownDomains);
    },
    index: (folder) => parts.keeper.get(folder),
    log: (line) => console.info(line),
    changed: parts.changed,
    ...(parts.synthesize && { synthesize: parts.synthesize }),
    ...(parts.heldNote && { heldNote: parts.heldNote }),
  });
  return {
    /** At every display tick, with the meetings that are shown. */
    tick(agenda: Agenda, now: Date): void {
      void runner.tick(agendaEvents(agenda), now);
    },
    has: (eventId: string): boolean => runner.pathFor(eventId) !== undefined,
    /** Opens the brief of an event in the app that opens Markdown. False when there is none to open. */
    async open(eventId: string): Promise<boolean> {
      const path = runner.pathFor(eventId);
      const checked = path && (await briefToOpen(path, join(parts.meetingsFolder(), 'briefs')));
      if (!checked) {
        console.info('briefs: a brief was not opened (not-found)');
        return false;
      }
      const failed = await shell.openPath(checked).catch(() => 'error');
      if (failed !== '') console.info('briefs: a brief was not opened (open)');
      return failed === '';
    },
  };
}
