import type { CalendarEvent } from '../../shared/types.ts';
import { meetingReach } from '../rules/reach.ts';
import { defaultLanguage, type Language } from './language.ts';

/**
 * The main language a recording of this meeting starts with (language.ts): by who is on its invite and the
 * owner's own domains, or the last one used when that tells nothing. No meeting is a recording made by hand.
 */
export function languageFor(
  event: CalendarEvent | undefined,
  ownDomains: readonly unknown[],
  last: unknown,
): Language {
  return defaultLanguage(meetingReach(event, ownDomains), last);
}
