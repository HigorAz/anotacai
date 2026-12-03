import type { ReminderRowView } from '../../core/display/reminderDesk.ts';

const hhmm = (iso: string) => iso.slice(11, 16);

/** The lines of a row besides its title. */
export function cardLines(row: ReminderRowView): { time: string; notes: string[] } {
  return {
    time: `${hhmm(row.start)} to ${hhmm(row.end)}`,
    notes: [
      ...(row.gongOnCall ? ['Gong is on this call'] : []),
      ...(row.isDue ? [] : ['At the same time as the meeting that is due']),
      ...(row.linkHost !== undefined ? [`Join opens ${row.linkHost}`] : []),
      ...(row.otherStarts ?? []).map((start) => `Another calendar says ${hhmm(start)}`),
    ],
  };
}
