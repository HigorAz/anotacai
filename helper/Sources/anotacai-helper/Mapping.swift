import EventKit
import Foundation

// How an event becomes JSON. Checked by `anotacai-helper selftest` with made up events: no store, no access.

/// What is read from an `EKParticipant`.
protocol Guest {
  var name: String? { get }
  var address: URL? { get }
  var isCurrentUser: Bool { get }
  var participantStatus: EKParticipantStatus { get }
  var participantType: EKParticipantType { get }
}

/// What is read from an `EKEvent`. Optional wherever EventKit can leave a value empty, whatever its header says.
protocol CalendarEntry {
  associatedtype Person: Guest
  var externalId: String? { get }
  var entryId: String? { get }
  var heading: String? { get }
  var firstMoment: Date? { get }
  var lastMoment: Date? { get }
  var originalMoment: Date? { get }  // only for an occurrence of a series
  var zone: TimeZone? { get }  // nil for all-day and floating events
  var isAllDay: Bool { get }
  var hasRecurrenceRules: Bool { get }
  var isDetached: Bool { get }
  var status: EKEventStatus { get }
  var organizer: Person? { get }
  var attendees: [Person]? { get }
  var location: String? { get }
  var notes: String? { get }
  var link: URL? { get }
  var calendarId: String? { get }
  var calendarName: String? { get }
}

/// The series of a moved occurrence.
struct Series {
  let isAllDay: Bool
  let zone: TimeZone?
}

// Sizes in UTF-16 units, as JavaScript counts. One huge invite must not fill the output.
let titleLimit = 2_000
let locationLimit = 4_000
let linkLimit = 4_000
// What is kept at each end of the notes: people reply above the old text, so a join link is often last.
let notesEnds = 100_000
let notesEndsOverBudget = 10_000
let notesBudget = 8 * 1024 * 1024  // bytes of JSON, all events together; the app takes 20 MB in all

/// All events, the first one first, so that the notes of later ones are cut when there is too much.
/// `here` is the zone of the Mac, in which EventKit gives events without a zone.
func describe<Entry: CalendarEntry>(_ entries: [(event: Entry, series: Series?)], here: TimeZone)
  -> [EventOutput]
{
  var left = notesBudget
  let key = { (entry: (event: Entry, series: Series?)) in
    (entry.event.firstMoment ?? .distantFuture, entry.event.entryId ?? "", entry.event.externalId ?? "")
  }
  let ordered = entries.sorted { key($0) < key($1) }
  return ordered.map { entry in
    var notes = ends(of: entry.event.notes, notesEnds)
    notes?.makeContiguousUTF8()  // to be read here and when it is printed
    if jsonSize(notes ?? "") > left { notes = ends(of: entry.event.notes, notesEndsOverBudget) }
    left = max(0, left - jsonSize(notes ?? ""))
    return describe(entry.event, series: entry.series, here: here, notes: notes)
  }
}

private func describe(_ event: some CalendarEntry, series: Series?, here: TimeZone, notes: String?)
  -> EventOutput
{
  let zone = event.zone ?? here
  let title = shortened(event.heading, to: titleLimit)
  let time = { (date: Date) in event.isAllDay ? isoDay(date, in: here) : isoTime(date, in: zone) }
  return EventOutput(
    externalId: event.externalId,
    eventId: event.entryId,
    isRecurring: event.hasRecurrenceRules || event.isDetached,
    occurrenceStart: (event.originalMoment ?? event.firstMoment).map {
      let zone = originalZone(
        isAllDay: event.isAllDay, isDetached: event.isDetached, eventZone: event.zone, series: series, here: here)
      return event.isAllDay ? isoDay($0, in: zone) : isoTime($0, in: zone)
    },
    title: title,
    titleCut: title?.utf16.count == event.heading?.utf16.count ? nil : true,
    start: event.firstMoment.map(time),
    end: event.firstMoment.flatMap { start in
      event.lastMoment.map { event.isAllDay ? exclusiveEndDay(start: start, end: $0, in: here) : time($0) }
    },
    isAllDay: event.isAllDay,
    status: statusName(event.status),
    myStatus: event.attendees?.first { $0.isCurrentUser }.map { participantName($0.participantStatus) },
    iAmOrganizer: event.organizer?.isCurrentUser ?? false,
    organizer: event.organizer.map(person),
    attendees: event.attendees?.filter { isGuest($0.participantType) }.map(person),
    groupGuest: event.attendees?.contains { $0.participantType == .group } == true ? true : nil,
    location: shortened(event.location, to: locationLimit),
    notes: notes,
    url: shortened(event.link?.absoluteString, to: linkLimit),
    calendarId: event.calendarId,
    calendarName: event.calendarName)
}

/// Without name and address when the address may be half of one: to the app, somebody who cannot be read.
private func person(_ guest: some Guest) -> PersonOutput {
  let url = guest.address?.absoluteString
  return PersonOutput(name: mayBeHalf(url) ? nil : guest.name, email: email(fromURL: url))
}

/// The zone the original start of an occurrence is written in.
func originalZone(isAllDay: Bool, isDetached: Bool, eventZone: TimeZone?, series: Series?, here: TimeZone)
  -> TimeZone
{
  if isAllDay {
    // EventKit gives the original of an all-day event at midnight of the Mac, unless the series is timed.
    guard isDetached, let series, !series.isAllDay else { return here }
    return series.zone ?? here
  }
  guard isDetached, let series else { return eventZone ?? here }
  return series.isAllDay ? here : series.zone ?? here
}

/// A room is not a guest, and the Microsoft Graph provider leaves it out too.
func isGuest(_ type: EKParticipantType) -> Bool {
  type != .room && type != .resource
}

// MARK: - Names

func stateName(_ status: EKAuthorizationStatus) -> String {
  switch status {
  case .fullAccess: "ok"
  case .denied: "denied"
  case .restricted: "restricted"
  default: "needs-auth"  // not asked yet, or allowed to write only
  }
}

func sourceName(_ type: EKSourceType) -> String {
  switch type {
  case .local: "local"
  case .exchange: "exchange"
  case .calDAV: "caldav"
  case .mobileMe: "mobileme"
  case .subscribed: "subscribed"
  case .birthdays: "birthdays"
  @unknown default: "unknown"
  }
}

func statusName(_ status: EKEventStatus) -> String {
  switch status {
  case .confirmed: "confirmed"
  case .tentative: "tentative"
  case .canceled: "canceled"
  case .none: "none"
  @unknown default: "none"
  }
}

func participantName(_ status: EKParticipantStatus) -> String {
  switch status {
  case .pending: "pending"
  case .accepted: "accepted"
  case .declined: "declined"
  case .tentative: "tentative"
  case .delegated: "delegated"
  case .completed: "completed"
  case .inProcess: "inProcess"
  case .unknown: "unknown"
  @unknown default: "unknown"
  }
}
