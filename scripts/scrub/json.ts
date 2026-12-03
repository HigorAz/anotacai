import { Scrubber } from './scrubber.ts';

const words = (s: string) => s.trim().split(/\s+/);
const DAYS = 'sunday monday tuesday wednesday thursday friday saturday';

// Every value that may stay, per key. A value not listed here is replaced like free text.
const ENUMS = new Map<string, Set<string>>(
  Object.entries({
    // Event, attendee, recurrence pattern, recurrence range and phone types share one key name.
    type: `singleInstance occurrence exception seriesMaster required optional resource daily weekly
      absoluteMonthly relativeMonthly absoluteYearly relativeYearly endDate noEnd numbered home business
      mobile other`,
    response: 'none organizer tentativelyAccepted accepted declined notResponded',
    myResponse: 'accepted declined tentative none organizer unknown',
    status: 'none confirmed tentative canceled cancelled',
    showAs: 'free tentative busy oof workingElsewhere unknown',
    availability: 'notSupported busy free tentative unavailable',
    participantStatus: 'unknown pending accepted declined tentative delegated completed inProcess',
    sensitivity: 'normal personal private confidential',
    importance: 'low normal high',
    contentType: 'text html',
    onlineMeetingProvider: 'unknown teamsForBusiness skypeForBusiness skypeForConsumer',
    locationType: `default conferenceRoom homeAddress businessAddress geoCoordinates streetAddress hotel
      restaurant localBusiness postalAddress`,
    uniqueIdType: 'unknown locationStore directory private bing',
    daysOfWeek: DAYS,
    firstDayOfWeek: DAYS,
    index: 'first second third fourth last',
    reason: 'deleted changed',
  }).map(([k, v]) => [k, new Set(words(v))]),
);
// Largest whole number that may stay, per key. Any other number becomes 0.
const NUMBERS = new Map([
  ['reminderMinutesBeforeStart', 40320],
  ['interval', 999],
  ['numberOfOccurrences', 999],
  ['dayOfMonth', 31],
  ['month', 12],
]);
const ZONE_KEYS = new Set(
  words('timeZone startTimeZone endTimeZone originalStartTimeZone originalEndTimeZone recurrenceTimeZone'),
);
const ID_KEYS = new Set(
  words(`id uid iCalUId changeKey seriesMasterId calendarId eventIdentifier occurrenceId transactionId uniqueId
    seriesId @odata.etag cancelledOccurrences exceptionOccurrences`),
);
const DATE_KEYS = new Set(
  words(`dateTime time date start end startDate endDate originalStart occurrenceDate createdDateTime
    lastModifiedDateTime creationDate lastModifiedDate`),
);
// Keys whose own name is safe to keep. Their values get no special treatment.
const PLAIN_KEYS = words(`
  value event events calendar calendars subject title notes body bodyPreview content location locations
  displayName locationUri coordinates latitude longitude address street city state countryOrRegion postalCode
  email name emailAddress organizer attendees responseStatus recurrence pattern range onlineMeeting
  onlineMeetingUrl joinUrl conferenceId tollNumber tollFreeNumbers quickDial phones number webLink url
  categories attachments hasAttachments isAllDay isCancelled isOrganizer isOnlineMeeting isReminderOn isDraft
  responseRequested allowNewTimeProposals hideAttendees hasAlarms isDetached isCurrentUser
  proposedNewTime
  @odata.context @odata.nextLink @odata.deltaLink @odata.type @odata.count @removed`);
const KNOWN_KEYS = new Set([
  ...ENUMS.keys(),
  ...NUMBERS.keys(),
  ...ZONE_KEYS,
  ...ID_KEYS,
  ...DATE_KEYS,
  ...PLAIN_KEYS,
]);

const DATE =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::(?:[0-5]\d|60)(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
// A link can hold an at sign too, and must stay a link.
const EMAIL = /^[^\s@/:]+@[^\s@/:]+$/;

function scrubValue(s: Scrubber, v: unknown, key: string): unknown {
  if (Array.isArray(v)) return v.map((x) => scrubValue(s, x, key));
  if (v !== null && typeof v === 'object') return scrubObject(s, v as Record<string, unknown>);
  if (typeof v === 'number') {
    return Number.isInteger(v) && v > 0 && v <= (NUMBERS.get(key) ?? 0) ? v : 0;
  }
  if (typeof v !== 'string') return v; // true, false and null say nothing about anyone
  if (ENUMS.get(key)?.has(v)) return v;
  // The fraction of a second is the one free run of digits in a date.
  if (DATE_KEYS.has(key) && DATE.test(v)) return v.replace(/\.\d+/, (f) => f.replace(/\d/g, '0'));
  if (ZONE_KEYS.has(key)) return s.zone(v);
  if (ID_KEYS.has(key)) return s.id(v);
  if (EMAIL.test(v)) return s.person(v).address;
  return s.text(v);
}

function scrubObject(s: Scrubber, o: Record<string, unknown>): Record<string, unknown> {
  const isAddress = (k: string) =>
    (k === 'address' || k === 'email') && typeof o[k] === 'string' && o[k] !== '';
  const addressKey = ['address', 'email'].find(isAddress);
  const person = addressKey ? s.person(o[addressKey] as string) : undefined;
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => {
      if (isAddress(k)) return [k, s.person(v as string).address];
      if (person && k === 'name') return [k, person.name];
      const key = KNOWN_KEYS.has(k) ? k : s.key(k);
      return [key, scrubValue(s, v, key)];
    }),
  );
}

export function scrubJson(raw: unknown): unknown {
  return scrubValue(new Scrubber(), raw, '');
}
