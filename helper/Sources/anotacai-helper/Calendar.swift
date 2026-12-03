import EventKit
import Foundation

let outputVersion = 1

struct StatusOutput: Encodable {
  let state: String
  let calendars: Int
  let sources: [String]
}

struct CalendarOutput: Encodable {
  let id: String
  let title: String
  let sourceType: String
}

struct CalendarListOutput: Encodable {
  let calendars: [CalendarOutput]
}

struct PersonOutput: Encodable {
  let name: String?
  let email: String?
}

/// `RawEventKitEvent` of src/core/calendar/event.ts. What is nil is left out.
struct EventOutput: Encodable {
  let externalId: String?
  let eventId: String?
  let isRecurring: Bool
  let occurrenceStart: String?
  let title: String?
  let titleCut: Bool?  // true when the title is not whole, else left out
  let start: String?
  let end: String?
  let isAllDay: Bool
  let status: String
  let myStatus: String?
  let iAmOrganizer: Bool
  let organizer: PersonOutput?
  let attendees: [PersonOutput]?
  let groupGuest: Bool?  // true when a guest is a group address, whose people are not listed; else left out
  let location: String?
  let notes: String?
  let url: String?
  let calendarId: String?
  let calendarName: String?
}

struct EventListOutput: Encodable {
  let version: Int
  let events: [EventOutput]
}

// MARK: - Commands

/// Reading the status never asks for access, and the store is only opened once access is there.
func calendarStatus() -> StatusOutput {
  let state = stateName(EKEventStore.authorizationStatus(for: .event))
  guard state == "ok" else { return StatusOutput(state: state, calendars: 0, sources: []) }
  let store = EKEventStore()
  return StatusOutput(
    state: state,
    calendars: store.calendars(for: .event).count,
    sources: Set(store.sources.map { sourceName($0.sourceType) }).sorted())
}

/// Shows the macOS prompt if the owner has not answered it yet, and waits for the answer.
func calendarRequest() async -> StatusOutput {
  // An error means no access, and the status below says so.
  _ = try? await EKEventStore().requestFullAccessToEvents()
  return calendarStatus()
}

func calendarList() throws -> CalendarListOutput {
  let store = try openStore()
  return CalendarListOutput(
    calendars: store.calendars(for: .event).map {
      CalendarOutput(
        id: $0.calendarIdentifier, title: $0.title,
        sourceType: $0.source.map { sourceName($0.sourceType) } ?? "unknown")
    })
}

func calendarEvents(_ request: EventsRequest) throws -> EventListOutput {
  let store = try openStore()
  var calendars: [EKCalendar]?
  if let ids = request.calendarIds {
    let chosen = store.calendars(for: .event).filter { ids.contains($0.calendarIdentifier) }
    // EventKit reads "no calendars" as "all calendars".
    if chosen.isEmpty { return EventListOutput(version: outputVersion, events: []) }
    calendars = chosen
  }
  let predicate = store.predicateForEvents(withStart: request.from, end: request.to, calendars: calendars)
  let found = store.events(matching: predicate).map { (event: $0, series: series(of: $0, in: store)) }
  return EventListOutput(version: outputVersion, events: describe(found, here: TimeZone.current))
}

private func openStore() throws -> EKEventStore {
  guard stateName(EKEventStore.authorizationStatus(for: .event)) == "ok" else { throw Failure.needsAuth }
  return EKEventStore()
}

// MARK: - EventKit objects

extension EKParticipant: Guest {
  // Not `url`: Swift takes it as never nil and crashes when it is.
  var address: URL? { value(forKey: "URL") as? URL }
}

extension EKEvent: CalendarEntry {
  // The header calls most of these non-null, but EventKit can still leave them empty.
  var externalId: String? { calendarItemExternalIdentifier }
  var entryId: String? { eventIdentifier }
  var heading: String? { title }
  var firstMoment: Date? { startDate }
  var lastMoment: Date? { endDate }
  var originalMoment: Date? { occurrenceDate }
  var zone: TimeZone? { timeZone }
  var link: URL? { url }
  var calendarId: String? { calendar?.calendarIdentifier }
  var calendarName: String? { calendar?.title }
}

/// The series of a moved occurrence, which may have a zone of its own.
private func series(of event: EKEvent, in store: EKEventStore) -> Series? {
  guard event.isDetached, let id = event.entryId,
    let series = store.event(withIdentifier: seriesIdentifier(id)), !series.isDetached
  else { return nil }
  return Series(isAllDay: series.isAllDay, zone: series.timeZone)
}
