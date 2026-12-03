// The longest value of each field of a rule, for the matcher (rules.ts) and the Rules page alike. Nothing here
// imports Node, so the page can use it.
export const RULE_LIMITS = {
  id: 100,
  titlePattern: 500,
  // The longest email address and domain name there can be.
  attendeeEmail: 320,
  attendeeDomain: 253,
  calendarId: 1024,
  // An event id is a UID of up to 2,000 units and the time of its occurrence (calendar/providers/icsAnswer.ts).
  eventId: 2100,
  seriesId: 2100,
} as const;

/** `rule-N`, with the smallest N above those in use. */
export function newRuleId(rules: readonly unknown[]): string {
  const used = rules.flatMap((r) => {
    const id = typeof r === 'object' && r !== null ? (r as { id?: unknown }).id : undefined;
    const m = typeof id === 'string' ? /^rule-(\d+)$/.exec(id) : null;
    return m ? [Number(m[1])] : [];
  });
  return `rule-${Math.max(0, ...used) + 1}`;
}
