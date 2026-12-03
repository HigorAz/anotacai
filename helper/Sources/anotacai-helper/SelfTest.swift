import EventKit
import Foundation

private struct FakeGuest: Guest {
  var name: String? = "Rui Lima"
  var address: URL? = URL(string: "mailto:rui@example.com")
  var isCurrentUser = false
  var participantStatus = EKParticipantStatus.pending
  var participantType = EKParticipantType.person
}

private struct FakeEntry: CalendarEntry {
  var externalId: String? = "U1"
  var entryId: String? = "CAL:U1"
  var heading: String? = "Standup"
  var firstMoment: Date?
  var lastMoment: Date?
  var originalMoment: Date?
  var zone: TimeZone?
  var isAllDay = false
  var hasRecurrenceRules = false
  var isDetached = false
  var status = EKEventStatus.confirmed
  var organizer: FakeGuest?
  var attendees: [FakeGuest]?
  var location: String?
  var notes: String?
  var link: URL?
  var calendarId: String? = "cal-1"
  var calendarName: String? = "Work"
}

/// An element of a made up window: what `teams watch` reads of a real one.
private struct FakeNode: WindowNode {
  var role: String?
  var title: String?
  var value: String?
  var domId: String?
  var classes: [String] = []
  var kids: [FakeNode] = []
  /// Where a press is written down, and whether it can be made.
  var presses: PressLog?
  var pressable = true
  func press() -> Bool {
    guard pressable else { return false }
    presses?.ids.append(domId ?? "(no id)")
    return true
  }
}

private final class PressLog {
  var ids: [String] = []
}

private func said(_ text: String) -> FakeNode { FakeNode(role: "AXStaticText", value: text) }
private func group(_ kids: [FakeNode], id: String? = nil, classes: [String] = [], title: String? = nil) -> FakeNode {
  FakeNode(role: "AXGroup", title: title, domId: id, classes: classes, kids: kids)
}
/// A row of the People panel as Teams lays it out: the label, the avatar with its form, the name a level below.
private func row(_ guid: String, _ name: String, state: String, speaking: Bool) -> FakeNode {
  let form = speaking ? ["fui-StyledText", "___4on9nh0", "fhuq1gn"] : ["fui-StyledText", "___17b04rt", "f71fsbu"]
  return FakeNode(
    role: "AXRow", title: name,
    kids: [
      group(
        [
          group([], id: "roster-avatar-img-8:orgid:\(guid)", classes: form),
          FakeNode(role: "AXImage", title: state, domId: "roster-mic-button-8:orgid:\(guid)"),
          group([said(name)]),
        ], id: "calling-roster-item-8:orgid:\(guid)", title: "\(name) \(state)")
    ])
}
/// A caption: the speaker's name and what was said.
private func caption(_ name: String, _ text: String) -> FakeNode {
  group([said(name), said(text)], classes: ["fui-ChatMessageCompact__body", "___10lx575"])
}
private func captions(_ lines: [FakeNode]) -> FakeNode {
  group([
    group([FakeNode(role: "AXButton", title: "ocultar legendas", domId: "captions-panel-dismiss-button")]),
    group([group(lines)]),
  ])
}
private func call(_ parts: [FakeNode]) -> FakeNode {
  FakeNode(
    role: "AXWebArea", title: "A meeting",
    kids: [group([FakeNode(role: "AXButton", title: "sair", domId: "hangup-button")]), group(parts)])
}

/// XCTest needs Xcode, which is not installed, so the pure functions are checked by this hidden command.
/// Prints the failures and exits 1 if there is one.
func selfTest() -> Int32 {
  var checks = 0
  var failures: [String] = []
  func expect(_ name: String, _ got: String?, _ want: String?) {
    checks += 1
    if got != want { failures.append("\(name): got \(got ?? "nil"), want \(want ?? "nil")") }
  }
  func zone(_ id: String) -> TimeZone { TimeZone(identifier: id)! }
  func at(_ utc: String) -> Date { ISO8601DateFormatter().date(from: utc)! }
  func time(_ name: String, _ utc: String, _ id: String, _ want: String) {
    expect(name, isoTime(at(utc), in: zone(id)), want)
  }

  // mic watch: whose input counts.
  func inputLive(_ name: String, _ uses: [(Int32, Bool)], _ parents: [Int32: Int32], _ want: Bool) {
    let got = othersUseInput(uses.map { InputUse(pid: $0.0, running: $0.1) }, app: 100, parents: parents)
    expect("mic watch: \(name)", String(got), String(want))
  }
  inputLive("nobody", [], [:], false)
  inputLive("another app", [(200, true)], [200: 1], true)
  inputLive("another app that stopped", [(200, false)], [200: 1], false)
  inputLive("Anotaçaí itself", [(100, true)], [100: 1], false)
  inputLive("Anotaçaí's audio service", [(101, true)], [101: 100, 100: 1], false)
  inputLive("a child of a child", [(102, true)], [102: 101, 101: 100, 100: 1], false)
  inputLive("ours and another", [(101, true), (300, true)], [101: 100, 300: 1], true)
  inputLive("a parent that is unknown", [(400, true)], [:], true)
  inputLive("parents in a loop", [(500, true)], [500: 501, 501: 500], true)

  time("negative offset", "2026-11-24T18:00:00Z", "America/Sao_Paulo", "2026-11-24T15:00:00-03:00")
  time("half hour", "2026-11-24T15:00:00Z", "Asia/Kolkata", "2026-11-24T20:30:00+05:30")
  time("quarter hour", "2026-11-24T15:00:00Z", "Asia/Kathmandu", "2026-11-24T20:45:00+05:45")
  time("negative half hour", "2026-01-24T15:00:00Z", "America/St_Johns", "2026-01-24T11:30:00-03:30")
  time("zero offset", "2026-01-24T15:00:00Z", "Europe/London", "2026-01-24T15:00:00+00:00")
  time("summer", "2026-07-24T15:00:00Z", "Europe/London", "2026-07-24T16:00:00+01:00")
  time("next day", "2026-11-24T23:30:00Z", "Pacific/Auckland", "2026-11-25T12:30:00+13:00")
  time("day before", "2026-11-24T01:30:00Z", "America/New_York", "2026-11-23T20:30:00-05:00")
  time("before clocks go forward", "2026-03-08T06:59:59Z", "America/New_York", "2026-03-08T01:59:59-05:00")
  time("after clocks go forward", "2026-03-08T07:00:00Z", "America/New_York", "2026-03-08T03:00:00-04:00")
  time("first 01:30 of two", "2026-11-01T05:30:00Z", "America/New_York", "2026-11-01T01:30:00-04:00")
  time("second 01:30 of two", "2026-11-01T06:30:00Z", "America/New_York", "2026-11-01T01:30:00-05:00")
  time("half hour clock change", "2026-04-04T15:00:00Z", "Australia/Lord_Howe", "2026-04-05T01:30:00+10:30")
  expect(
    "fractions are dropped",
    isoTime(Date(timeIntervalSince1970: 1_764_000_000.9), in: zone("Etc/UTC")), "2025-11-24T16:00:00+00:00")
  expect(
    "fractions before 1970 are dropped downwards",
    isoTime(Date(timeIntervalSince1970: -0.5), in: zone("Etc/UTC")), "1969-12-31T23:59:59+00:00")

  expect("day", isoDay(at("2026-11-24T02:00:00Z"), in: zone("America/Sao_Paulo")), "2026-11-23")
  expect("all-day start", isoDay(at("2026-11-24T03:00:00Z"), in: zone("America/Sao_Paulo")), "2026-11-24")
  // Midnight does not exist on this day in this zone: the day starts at 01:00.
  expect("day without midnight", isoDay(at("2018-11-04T03:00:00Z"), in: zone("America/Sao_Paulo")), "2018-11-04")
  func end(_ name: String, _ from: String, _ to: String, _ id: String, _ want: String) {
    expect(name, exclusiveEndDay(start: at(from), end: at(to), in: zone(id)), want)
  }
  end("ends 23:59:59", "2026-11-24T03:00:00Z", "2026-11-25T02:59:59Z", "America/Sao_Paulo", "2026-11-25")
  end("ends at midnight", "2026-11-24T03:00:00Z", "2026-11-25T03:00:00Z", "America/Sao_Paulo", "2026-11-25")
  end("two days", "2026-11-24T03:00:00Z", "2026-11-26T02:59:59Z", "America/Sao_Paulo", "2026-11-26")
  end("no length", "2026-11-24T03:00:00Z", "2026-11-24T03:00:00Z", "America/Sao_Paulo", "2026-11-25")
  end("last day of the month", "2026-11-30T00:00:00Z", "2026-11-30T23:59:59Z", "Europe/London", "2026-12-01")
  end("over a short day", "2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z", "America/New_York", "2026-03-09")
  end("over a long day", "2026-11-01T04:00:00Z", "2026-11-02T04:59:59Z", "America/New_York", "2026-11-02")
  end("up to a day without midnight", "2018-11-03T03:00:00Z", "2018-11-04T03:00:00Z", "America/Sao_Paulo", "2018-11-04")

  func parsed(_ text: String) -> String? { parseTime(text).map { isoTime($0, in: zone("Etc/UTC")) } }
  expect("parse fractions", parsed("2026-11-24T03:00:00.000Z"), "2026-11-24T03:00:00+00:00")
  expect("parse plain", parsed("2026-11-24T03:00:00Z"), "2026-11-24T03:00:00+00:00")
  expect("parse offset", parsed("2026-11-24T00:00:00-03:00"), "2026-11-24T03:00:00+00:00")
  expect("parse date alone", parsed("2026-11-24"), nil)
  expect("parse words", parsed("tomorrow"), nil)

  expect("mailto", email(fromURL: "mailto:ana@example.com"), "ana@example.com")
  expect("mailto in capitals", email(fromURL: "MAILTO:Ana@example.com"), "Ana@example.com")
  expect("mailto with query", email(fromURL: "mailto:ana@example.com?subject=x"), "ana@example.com")
  expect("mailto escaped", email(fromURL: "mailto:ana%40example.com"), "ana@example.com")
  expect("mailto with tag", email(fromURL: "mailto:ana+work=x@example.com"), "ana+work=x@example.com")
  expect("mailto empty", email(fromURL: "mailto:"), nil)
  expect("mailto without address", email(fromURL: "mailto:ana"), nil)
  expect("mailto two addresses", email(fromURL: "mailto:ana@example.com,rui@example.com"), nil)
  expect("mailto with spaces", email(fromURL: "mailto:Ana%20Souza%20ana@example.com"), nil)
  expect("path", email(fromURL: "/SMTP:ana@example.com"), "ana@example.com")
  expect("path with folders", email(fromURL: "/o=Example/users/ana@example.com/"), "ana@example.com")
  expect("bare address", email(fromURL: "ana@example.com"), "ana@example.com")
  expect("Exchange name without address", email(fromURL: "/o=Example/ou=Group/cn=Recipients/cn=ana"), nil)
  expect("principal path", email(fromURL: "/aMjQ1/principal/"), nil)
  expect("invalid", email(fromURL: "invalid:nomail"), nil)
  expect("web address", email(fromURL: "https://example.com/ana@example.com"), nil)
  expect("urn", email(fromURL: "urn:uuid:1"), nil)
  expect("missing", email(fromURL: nil), nil)
  for (what, text) in [
    ("half of an address with a slash", "x/ana@example.com"), ("the same deeper", "x/y/ana@example.com"),
    ("an address in a folder", "/eve@other.example/ana@example.com"),
    ("an address in a folder, escaped", "/eve%40other.example/ana@example.com"),
    ("an address in a folder, badly escaped", "/eve%4/ana@example.com"),
    ("an address in the last folder", "/o=Example/eve@other.example/SMTP:ana@example.com"),
    ("a host and not a folder", "//ana@example.com"), ("a host before the path", "//other.example/ana@example.com"),
    ("a path behind a scheme", "x:/y/ana@example.com"), ("a path behind an escaped scheme", "/x%3Ay/ana@example.com"),
  ] { expect(what, email(fromURL: text), nil) }
  expect("folders without address", email(fromURL: "/o=Example/ou=Group/cn=ana@example.com"), "cn=ana@example.com")
  expect("mailto with a slash is whole", email(fromURL: "mailto:x/ana@example.com"), "x/ana@example.com")
  expect("an escaped slash is whole", email(fromURL: "x%2Fana@example.com"), "x/ana@example.com")
  expect("a slash at the end", email(fromURL: "ana@example.com/"), "ana@example.com")
  expect("empty", email(fromURL: ""), nil)

  expect("series of a moved occurrence", seriesIdentifier("A:B/RID=773"), "A:B")
  expect("series of any other", seriesIdentifier("A:B"), "A:B")

  // MARK: names

  func name<T>(_ got: String, _ value: T, _ want: String) { expect("name of \(value)", got, want) }
  for (status, want) in [
    (EKAuthorizationStatus.fullAccess, "ok"), (.denied, "denied"), (.restricted, "restricted"),
    (.notDetermined, "needs-auth"), (.writeOnly, "needs-auth"),
  ] { name(stateName(status), status.rawValue, want) }
  for (status, want) in [
    (EKEventStatus.none, "none"), (.confirmed, "confirmed"), (.tentative, "tentative"), (.canceled, "canceled"),
  ] { name(statusName(status), status.rawValue, want) }
  for (status, want) in [
    (EKParticipantStatus.unknown, "unknown"), (.pending, "pending"), (.accepted, "accepted"),
    (.declined, "declined"), (.tentative, "tentative"), (.delegated, "delegated"), (.completed, "completed"),
    (.inProcess, "inProcess"),
  ] { name(participantName(status), status.rawValue, want) }
  for (type, want) in [
    (EKSourceType.local, "local"), (.exchange, "exchange"), (.calDAV, "caldav"), (.mobileMe, "mobileme"),
    (.subscribed, "subscribed"), (.birthdays, "birthdays"),
  ] { name(sourceName(type), type.rawValue, want) }
  for (type, want) in [
    (EKParticipantType.unknown, true), (.person, true), (.group, true), (.room, false), (.resource, false),
  ] { expect("guest type \(type.rawValue)", "\(isGuest(type))", "\(want)") }

  // MARK: one event

  let mac = zone("America/Sao_Paulo")
  let newYork = zone("America/New_York")
  let plain = FakeEntry(
    firstMoment: at("2026-11-24T18:00:00Z"), lastMoment: at("2026-11-24T18:30:00Z"), zone: newYork)
  func described(
    _ event: FakeEntry, series: Series? = nil, here: TimeZone? = nil
  ) -> EventOutput { describe([(event: event, series: series)], here: here ?? mac)[0] }

  let one = described(plain)
  expect("external id", one.externalId, "U1")
  expect("event id", one.eventId, "CAL:U1")
  expect("title", one.title, "Standup")
  expect("start in the zone of the event", one.start, "2026-11-24T13:00:00-05:00")
  expect("end in the zone of the event", one.end, "2026-11-24T13:30:00-05:00")
  expect("status", one.status, "confirmed")
  expect("calendar id", one.calendarId, "cal-1")
  expect("calendar name", one.calendarName, "Work")
  expect("not all-day", "\(one.isAllDay)", "false")
  expect("no guest list", one.attendees.map { "\($0.count)" }, nil)
  expect("no status of mine", one.myStatus, nil)
  expect("not organizer", "\(one.iAmOrganizer)", "false")
  expect("single event: original is the start", one.occurrenceStart, "2026-11-24T13:00:00-05:00")

  var floating = plain
  floating.zone = nil
  expect("floating start", described(floating).start, "2026-11-24T15:00:00-03:00")
  expect("floating original", described(floating).occurrenceStart, "2026-11-24T15:00:00-03:00")

  var empty = plain
  empty.firstMoment = nil
  expect("no start", described(empty).start, nil)
  expect("no start, no end", described(empty).end, nil)
  expect("no start, no original", described(empty).occurrenceStart, nil)

  func recurring(_ rules: Bool, _ detached: Bool) -> String {
    var e = plain
    e.hasRecurrenceRules = rules
    e.isDetached = detached
    return "\(described(e).isRecurring)"
  }
  expect("single event", recurring(false, false), "false")
  expect("in a series", recurring(true, false), "true")
  expect("moved out of a series", recurring(false, true), "true")
  expect("moved, with rules", recurring(true, true), "true")

  var moved = plain
  moved.isDetached = true
  moved.originalMoment = at("2026-11-23T18:00:00Z")
  expect("moved: the start stays its own", described(moved).start, "2026-11-24T13:00:00-05:00")
  expect("moved: original in the zone of the series",
    described(moved, series: Series(isAllDay: false, zone: mac)).occurrenceStart, "2026-11-23T15:00:00-03:00")
  expect("moved, series without zone: the Mac's",
    described(moved, series: Series(isAllDay: false, zone: nil)).occurrenceStart, "2026-11-23T15:00:00-03:00")
  expect("moved, series not found: its own zone", described(moved).occurrenceStart, "2026-11-23T13:00:00-05:00")
  expect("moved out of an all-day series: midnight of the Mac",
    described(moved, series: Series(isAllDay: true, zone: newYork)).occurrenceStart, "2026-11-23T15:00:00-03:00")
  var unmoved = moved
  unmoved.isDetached = false
  expect("not moved: its own zone even if a series is given",
    described(unmoved, series: Series(isAllDay: false, zone: mac)).occurrenceStart, "2026-11-23T13:00:00-05:00")

  // All-day. EventKit gives its dates at midnight of the Mac, whatever zone the event names.
  func allDay(here: TimeZone, named: TimeZone?, day: String, detached: Bool = false) -> FakeEntry {
    let start = ISO8601DateFormatter().date(from: "\(day)T00:00:00Z")!
    let midnight = start.addingTimeInterval(-TimeInterval(here.secondsFromGMT(for: start)))
    return FakeEntry(
      firstMoment: midnight, lastMoment: midnight.addingTimeInterval(86_399), originalMoment: midnight,
      zone: named, isAllDay: true, hasRecurrenceRules: true, isDetached: detached)
  }
  for (what, here, named) in [
    ("Mac -03:00, series New York", mac, newYork), ("Mac New York, series -03:00", newYork, mac),
    ("Mac Auckland, series New York", zone("Pacific/Auckland"), newYork),
  ] {
    let event = allDay(here: here, named: named, day: "2026-11-24")
    let out = described(event, here: here)
    expect("all-day start, \(what)", out.start, "2026-11-24")
    expect("all-day end, \(what)", out.end, "2026-11-25")
    expect("all-day original is the start, \(what)", out.occurrenceStart, out.start)
    let detached = allDay(here: here, named: named, day: "2026-11-24", detached: true)
    let inAllDay = described(detached, series: Series(isAllDay: true, zone: named), here: here)
    expect("all-day, edited in an all-day series, \(what)", inAllDay.occurrenceStart, "2026-11-24")
    expect("all-day, edited, series not found, \(what)", described(detached, here: here).occurrenceStart, "2026-11-24")
  }
  var madeAllDay = allDay(here: mac, named: nil, day: "2026-11-24", detached: true)
  madeAllDay.originalMoment = at("2026-11-24T01:00:00Z")  // 20:00 the day before in New York, 22:00 in the Mac
  expect("made all-day: the day in the zone of the series",
    described(madeAllDay, series: Series(isAllDay: false, zone: newYork)).occurrenceStart, "2026-11-23")
  madeAllDay.originalMoment = at("2026-11-24T04:00:00Z")  // 23:00 on the 23rd in New York, 01:00 on the 24th here
  expect("made all-day: not the day of the Mac",
    described(madeAllDay, series: Series(isAllDay: false, zone: newYork)).occurrenceStart, "2026-11-23")
  expect("made all-day, series without zone: the day of the Mac",
    described(madeAllDay, series: Series(isAllDay: false, zone: nil)).occurrenceStart, "2026-11-24")

  madeAllDay.isDetached = false
  expect("all-day, not moved: the Mac's day even if a timed series is given",
    described(madeAllDay, series: Series(isAllDay: false, zone: newYork)).occurrenceStart, "2026-11-24")

  // MARK: people

  var meeting = plain
  let me = FakeGuest(name: "Ana Souza", address: nil, isCurrentUser: true, participantStatus: .accepted)
  meeting.attendees = [
    FakeGuest(participantStatus: .declined), me, FakeGuest(name: "Room 4", participantType: .room),
    FakeGuest(name: "Projector", participantType: .resource), FakeGuest(name: nil, address: nil),
  ]
  let people = described(meeting)
  expect("guests, no rooms", people.attendees?.map { $0.name ?? "-" }.joined(separator: ","), "Rui Lima,Ana Souza,-")
  expect(
    "guest addresses", people.attendees?.map { $0.email ?? "-" }.joined(separator: ","), "rui@example.com,-,-")
  expect("no group among them", people.groupGuest.map { "\($0)" }, nil)
  expect("my status", people.myStatus, "accepted")
  // A group address stays a guest, and the event says that one of its guests is a group.
  var listed = plain
  listed.attendees = [me, FakeGuest(name: "Team", address: URL(string: "mailto:team@example.com"), participantType: .group)]
  expect("a group is a guest", described(listed).attendees?.map { $0.name ?? "-" }.joined(separator: ","), "Ana Souza,Team")
  expect("and is told", described(listed).groupGuest.map { "\($0)" }, "true")
  listed.attendees = nil
  expect("no list, no group", described(listed).groupGuest.map { "\($0)" }, nil)
  expect("not my meeting", "\(people.iAmOrganizer)", "false")
  meeting.attendees = [
    FakeGuest(address: URL(string: "x/ana@example.com")), FakeGuest(address: URL(string: "https://example.com/users/ana/")),
    FakeGuest(address: URL(string: "mailto:x/ana@example.com")),
  ]
  expect(
    "a guest with half an address cannot be read, one without has a name, one with a slash is whole",
    described(meeting).attendees?.map { "\($0.name ?? "-") \($0.email ?? "-")" }.joined(separator: ","),
    "- -,Rui Lima -,Rui Lima x/ana@example.com")
  meeting.organizer = FakeGuest(address: URL(string: "https://example.com/ana@example.com"))
  expect("nor an organizer", described(meeting).organizer.map { "\($0.name ?? "-") \($0.email ?? "-")" }, "- -")
  meeting.organizer = nil
  meeting.attendees = []
  expect("empty guest list stays a list", described(meeting).attendees.map { "\($0.count)" }, "0")
  meeting.organizer = FakeGuest(isCurrentUser: false)
  expect("organizer", described(meeting).organizer?.email, "rui@example.com")
  expect("somebody else organizes", "\(described(meeting).iAmOrganizer)", "false")
  meeting.organizer = me
  expect("I organize", "\(described(meeting).iAmOrganizer)", "true")

  // MARK: long texts

  func length(_ text: String?) -> String? { text.map { "\($0.utf16.count)" } }
  let long = String(repeating: "a", count: 300_000)
  var huge = plain
  huge.heading = long
  huge.location = long
  huge.notes = long
  huge.link = URL(string: "https://example.com/" + long)
  let small = described(huge)
  expect("long title", length(small.title), "2000")
  expect("long location", length(small.location), "4000")
  expect("long notes: both ends and a line break", length(small.notes), "200001")
  expect("long link is lost, not broken", small.url, "")
  expect("a long title says so", small.titleCut.map { "\($0)" }, "true")
  func json(_ event: FakeEntry) -> String {
    String(decoding: (try? JSONEncoder().encode(described(event))) ?? Data(), as: UTF8.self)
  }
  expect("in the output", "\(json(huge).contains("\"titleCut\":true"))", "true")
  expect("a whole title says nothing", "\(json(plain).contains("titleCut"))", "false")
  var titled = plain
  titled.heading = nil
  expect("nor does none", "\(json(titled).contains("titleCut"))", "false")
  titled.heading = "e" + String(repeating: "\u{301}", count: 3_000)
  expect("one endless letter is cut to nothing", described(titled).title, "")
  expect("and says so", described(titled).titleCut.map { "\($0)" }, "true")
  // Whatever it is made of: the start of the title, and the mark if and only if that is not all of it.
  var wrong = 0
  var marked = 0
  for (kind, piece) in ["b", "word ", " ", "\u{301}", "\u{200B}", "\u{1F600}", "\u{1100}\u{1161}", "\u{E9}"].enumerated() {
    for size in Array(1_980...2_020) + [900, 3_000, 4_000] {
      let filler = String(repeating: piece, count: size / piece.utf16.count)
      titled.heading = kind % 2 == 0 ? filler + " end" : "x" + filler
      let heading = Array(titled.heading!.utf16)
      let out = described(titled)
      let kept = Array((out.title ?? "").utf16)
      if out.titleCut == true { marked += 1 }
      if !heading.starts(with: kept) || (out.titleCut == true) != (kept.count < heading.count) { wrong += 1 }
      if (out.titleCut == true) != (heading.count > titleLimit) { wrong += 1 }
    }
  }
  expect("marks of titles that are wrong", "\(wrong)", "0")
  expect("titles with a mark", "\(marked > 100)", "true")
  huge.location = String(repeating: "a", count: 4_000)
  huge.notes = String(repeating: "a", count: 200_000)
  huge.link = URL(string: "https://example.com/" + String(repeating: "a", count: 3_980))
  let whole = described(huge)
  expect("location at the limit", whole.location, huge.location)
  expect("notes at the limit", whole.notes, huge.notes)
  expect("link at the limit", whole.url, huge.link?.absoluteString)

  expect("at the limit", length(shortened(String(repeating: "a", count: 2_000), to: 2_000)), "2000")
  expect("one over the limit", length(shortened(String(repeating: "a", count: 2_001), to: 2_000)), "2000")
  let accents = String(repeating: "\u{E9}", count: 2_000)
  expect("at the limit in two byte letters", shortened(accents, to: 2_000), accents)
  expect("nothing to cut", shortened(nil, to: 5), nil)
  expect("never inside a surrogate pair", shortened("aaaa\u{1F600}b", to: 5), "aaaa")
  expect("surrogate pair that fits", shortened("aaaa\u{1F600}b", to: 6), "aaaa\u{1F600}")
  expect("never inside a combined letter", length(shortened("aaaae\u{301}b", to: 5)), "4")
  expect("never inside a family", shortened("aa\u{1F468}\u{200D}\u{1F469}b", to: 5), "aa")
  expect("one endless letter", shortened("e" + String(repeating: "\u{301}", count: 3_000), to: 2_000), "")
  expect("cut at white space", shortened("one two three", to: 9), "one two ")
  expect("white space at the cut", shortened("one two three", to: 7), "one two")
  expect("white space just before the cut", shortened("one two three", to: 8), "one two ")
  expect("a tab is white space", shortened("one two\tthree", to: 10), "one two\t")
  expect("a link over the cut is lost whole", shortened("see https://example.com/abc now", to: 20), "see ")
  expect("a link in quotes over the cut", shortened("<a href=\"https://example.com/abc\">", to: 20), "<a ")
  expect("a link that ends at the cut stays", shortened("https://example.com next", to: 19), "https://example.com")
  expect("a link before the cut stays", shortened("https://a.example then words", to: 20), "https://a.example ")
  expect("a run as long as the limit is not cut hard", shortened("a " + "bbbbb" + " c", to: 5), "a ")
  expect("a run over the limit is", shortened("a " + "bbbbbb" + " c", to: 5), "a bbb")
  expect("the first word of the end is not cut", ends(of: "one two three four fives", 5), "one \nfives")
  expect("the last words start at white space", ends(of: "one two three four five seven", 8), "one two \n seven")
  expect("last words", ends(of: "one two three four five", 5), "one \n five")
  expect("ends of a short text", ends(of: "one two three", 7), "one two three")
  expect("ends, white space at both cuts", ends(of: "one two three", 5), "one \nthree")
  expect("ends, a run as long as the limit", ends(of: "aa bb cc ddddd ee", 5), "aa bb\n ee")
  expect("ends, never inside a joined sign", ends(of: "aa bb cc ddd\u{600} ee", 5), "aa bb\nee")
  expect("a space without break is white space", shortened("ab\u{A0}cdef", to: 5), "ab\u{A0}")
  expect("ends, a space that belongs to a sign is not white space", ends(of: "aa bb cc \u{600} ccc", 3), "aa \n")
  let br = "\u{1F1E7}\u{1F1F7}"
  expect("ends, never inside a flag", ends(of: "x" + String(repeating: br, count: 10), 6), "x\(br)\n\(br)")
  expect("ends, never inside a family with an accent",
    ends(of: "aaaaaaaaaa\u{1F468}\u{301}\u{200D}\u{1F469}bb", 4), "aaaa\nbb")
  expect("ends, never inside a sign joined to a family",
    ends(of: "aaaaaaaaaa\u{A9}\u{301}\u{200D}\u{1F469}bb", 4), "aaaa\nbb")
  expect("an ideographic space is white space",
    shortened("\u{4F1A}\u{4F1A}\u{3000}\u{4F1A}\u{4F1A}\u{4F1A}\u{4F1A}", to: 5), "\u{4F1A}\u{4F1A}\u{3000}")
  expect("ends, hard", ends(of: "aaaabbbbcccc", 4), "aaaa\ncccc")
  expect("ends, no notes", ends(of: nil, 4), nil)
  expect("ends, one endless letter", ends(of: "e" + String(repeating: "\u{301}", count: 30), 4), "\n")
  expect("ends, family", ends(of: "aab\u{1F468}\u{200D}\u{1F469}bcc", 4), "aab\nbcc")

  expect("a space with an accent on it is one character", shortened("ab \u{301}cd", to: 4), "ab \u{301}")
  expect("never between a space and its accent", shortened("ab \u{301}cdef", to: 5), "ab")
  expect("the same at the end", ends(of: "aaaaaa bb \u{301}ccc", 4), "aaaa\nccc")

  // MARK: join links in long notes

  let block = """
    ________________________________________________________________________________
    Microsoft Teams meeting
    Join: https://teams.microsoft.com/meet/123456789?p=Abc123
    Meeting ID: 123 456 789
    """
  let teams = "https://teams.microsoft.com/meet/123456789?p=Abc123"
  func replies(_ count: Int) -> String {
    let words = String(repeating: "Thanks, the plan works for me and the numbers look right. ", count: 55)
    return (0..<count).map { "From: Ana Souza\nTo: Rui Lima\nSubject: Plan \($0)\n\(words)\n" }.joined() + block
  }
  func kept(_ notes: String, _ link: String, over: Bool = false) -> String {
    var event = plain
    event.notes = notes
    let text = over ? ends(of: notes, notesEndsOverBudget) : described(event).notes
    return "\(text?.contains(link) ?? false)"
  }
  for count in [1, 6, 20, 100, 400] {
    expect("link after \(count) replies", kept(replies(count), teams), "true")
    expect("link after \(count) replies, over budget", kept(replies(count), teams, over: true), "true")
  }
  expect("6 replies are whole", length(ends(of: replies(6), notesEnds)), length(replies(6)))
  expect("400 replies are cut", "\(replies(400).utf16.count > 200_000)", "true")

  // Every form, at every place around both cuts: whole, or nothing of it.
  let forms = [
    "https://acme.zoom.us/j/9123456789?pwd=Abc.1", "acme.zoom.us/j/9123456789",
    "https&#58;//acme.zoom.us/j/9123456789", "HTTPS&#X3A;//acme.zoom.us/j/9123456789", "meet.google.com/abc-defg-hij",
    "ACME.WEBEX.COM/meet/ana", "teams.live.com/meet/123456", "teams.cloud.microsoft/meet/123456",
    "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Facme.zoom.us%2Fj%2F9123456789",
    "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context={\"Tid\":\"1\",\"Oid\":\"2\"}",
    "https&#58;//example.com/r/9123456789", "https&#X3A;//example.com/r/9123456789",
    "https://example.com/l\u{1ECB}ch/9123456789", "https://example.com/r\u{E9}uni\u{E3}o/9123456789",
  ]
  let word = String(repeating: "\u{E7} ", count: 300)  // words and spaces
  let cjk = String(repeating: "\u{4F1A}\u{8B70}", count: 300)  // no spaces
  for (kind, filler, limit) in [("words", word, 200), ("CJK", cjk, 200)] {
    for link in forms {
      var broken = 0
      var seen = 0
      let units = Array(filler)
      for place in 0...units.count {
        let gap = kind == "words" ? " " : ""
        let text = String(units[..<place]) + gap + link + gap + String(units[place...])
        for out in [shortened(text, to: limit), ends(of: text, limit)] {
          guard let out else { continue }
          if out.contains(link) { seen += 1 }
          let rest = out.replacingOccurrences(of: link, with: "")
          if rest.contains(where: { !filler.contains($0) && $0 != "\n" && $0 != " " }) { broken += 1 }
        }
      }
      expect("\(kind): \(link.prefix(30)) is never broken", "\(broken)", "0")
      expect("\(kind): \(link.prefix(30)) is seen", "\(seen > 150)", "true")
    }
  }
  expect("a run of addresses is left out whole at both ends", ends(of: String(repeating: forms[0], count: 50), 200), "\n")
  let ten = String(repeating: "\u{4F1A}", count: 10)
  expect("a letter with an accent before an address is left out whole",
    shortened(ten + "\u{4F1A}\u{301}" + forms[1], to: 20), ten)
  expect("a sign around the last letter of an address is left out with it",
    ends(of: ten + ten + forms[1] + "\u{20DD}" + ten, 15), ten + ten.prefix(5) + "\n" + ten)
  let wall = String(repeating: "\u{4F1A}\u{8B70}", count: 150_000)
  expect("CJK without link is not emptied", length(ends(of: wall, notesEnds)), "200001")
  expect("CJK, link at the start", kept(teams + wall, teams), "true")
  expect("CJK, link at the end", kept(wall + teams, teams), "true")
  expect("CJK, link at both ends", kept(teams + wall + forms[0], teams), "true")
  expect("CJK, link at both ends, the last", kept(teams + wall + forms[0], forms[0]), "true")
  expect("CJK, over budget, at the start", kept(teams + wall, teams, over: true), "true")
  expect("CJK, over budget, at the end", kept(wall + teams, teams, over: true), "true")
  expect("CJK title is not emptied", length(shortened(wall, to: titleLimit)), "2000")
  var room = plain
  room.location = "Room 4 " + String(repeating: "x ", count: 1_000) + forms[1]
  expect("bare Zoom address behind a long location", "\(described(room).location?.hasSuffix(forms[1]) ?? false)", "true")
  for (name, host) in [
    ("teams", "teams.microsoft.com"), ("cloud", "teams.cloud.microsoft"), ("live", "teams.live.com"),
    ("zoom", "zoom.us"), ("meet", "meet.google.com"), ("webex", "webex.com"),
  ] {
    expect("bare \(name) host is not cut", shortened(cjk + host + "/abcdefghij", to: 610), cjk)
  }
  expect("a long word that is no address is cut", shortened("\u{4F1A}" + String(repeating: "b", count: 20), to: 10),
    "\u{4F1A}bbbbbbbbb")

  func day(_ n: Int, _ notes: String?) -> (event: FakeEntry, series: Series?) {
    var event = plain
    event.entryId = "\(n)"
    event.firstMoment = plain.firstMoment!.addingTimeInterval(TimeInterval(n * 86_400))
    event.notes = notes
    return (event, nil)
  }

  // MARK: comments

  // Comments are removed before a cut only: 2,000 is over the limit of 1,000 at each end.
  let filler = String(repeating: "word ", count: 600)
  let after = filler + "see " + teams
  expect("a comment cut open hides no link",
    "\(ends(of: "<!-- " + filler + " -->" + after, 1_000)?.contains("<!--") ?? true)", "false")
  expect("a comment in the middle", ends(of: "aa <!-- \(filler) --> bb", 10), "aa   bb")
  expect("a comment leaves a space", ends(of: "a<!--x-->b" + filler, 1_000)?.prefix(4).description, "a bw")
  expect("an old style end", ends(of: "a<!-- \(filler) --!>b", 10), "a b")
  expect("an empty comment", ends(of: "a<!-->b<!--->c" + filler, 1_000)?.prefix(6).description, "a b cw")
  expect("a comment that never ends stays", "\(ends(of: "aa <!-- " + filler, 1_000)?.contains("<!--") ?? false)", "true")
  expect("no comment is made by removing one",
    "\(ends(of: "x <!-<!-- y -->- " + filler + " -->", 1_000)?.contains("<!--") ?? true)", "false")
  expect("short notes keep their comments", ends(of: "a <!-- b --> c", 1_000), "a <!-- b --> c")
  expect("notes at the limit keep their comments", ends(of: "aa <!-- b --> c", 8), "aa <!-- b --> c")
  expect("notes that fit without comments are whole", ends(of: "a<!-- \(filler) -->" + "b", 5), "a b")
  expect("over budget too",
    "\(ends(of: "<!-- " + String(repeating: filler, count: 8) + " -->" + after, notesEndsOverBudget)?.contains("<!--") ?? true)",
    "false")

  // MARK: speed

  // One text of 8 MB must not use up the 15 s the app waits. Processor time, so that a busy machine passes.
  func bridged(_ text: String) -> String {
    let units = Array(text.utf16)
    return NSString(characters: units, length: units.count) as String
  }
  let hostile = [
    ("letters", "a"), ("accents", "\u{E9}"), ("combining marks", "e\u{301}"), ("only marks", "\u{301}"),
    ("flags", "\u{1F1E7}\u{1F1F7}"), ("one flag letter", "\u{1F1E7}"), ("family", "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}"),
    ("one endless family", "\u{1F468}\u{200D}"), ("CJK", "\u{4F1A}"), ("Hindi", "\u{915}\u{94D}"),
    ("prefix signs", "\u{600}"), ("addresses", "https://zoom.us/j/1?x="), ("words", "word "), ("spaces", " "),
    ("open comments", "<!--"), ("comments", "<!-- x -->"), ("line ends", "\r\n"),
  ]
  let hostileSize = 8_000_000
  for (what, unit) in hostile {
    let text = String(repeating: unit, count: hostileSize / unit.utf16.count)
    for (kind, notes) in [("native", text), ("bridged", bridged(text))] {
      let (event, _) = day(0, notes)
      var invite = event
      invite.heading = notes
      invite.location = notes
      let began = clock()
      _ = describe([(event: invite, series: nil)], here: mac)
      let seconds = Double(clock() - began) / Double(CLOCKS_PER_SEC)
      expect("\(what), \(kind), took \(seconds < 1 ? "" : "\(seconds)")", "\(seconds < 1)", "true")

    }
  }

  let week41 = (0..<41).map { day($0, bridged(String(repeating: "\u{E9}", count: 200_000))) }
  let weekBegan = clock()
  _ = describe(week41, here: mac)
  expect("8 MB in 41 events", "\(Double(clock() - weekBegan) / Double(CLOCKS_PER_SEC) < 1)", "true")

  // MARK: budget

  expect("size of plain text", "\(jsonSize("abc"))", "3")
  expect("size of two byte letters", "\(jsonSize("\u{E9}\u{E9}"))", "4")
  expect("size of CJK", "\(jsonSize("\u{4F1A}"))", "3")
  expect("size of quotes and breaks", "\(jsonSize("\"\\\n"))", "6")
  expect("size of control characters", "\(jsonSize("\u{1}\u{1F}"))", "12")
  func lengths(_ entries: [(event: FakeEntry, series: Series?)]) -> String {
    describe(entries, here: mac).map { "\($0.eventId ?? "-"):\($0.notes?.utf16.count ?? -1)" }.joined(separator: " ")
  }
  let full = String(repeating: "a", count: 200_000)
  // 8 MB hold 41 notes of 200,000 and not 42.
  let week = describe((0..<45).map { day($0, full) }, here: mac).map { $0.notes?.utf16.count ?? -1 }
  expect("notes within the budget", "\(week[..<41].allSatisfy { $0 == 200_000 })", "true")
  expect("notes over the budget", week[41...].map(String.init).joined(separator: " "), "20001 20001 20001 20001")
  expect(
    "the first event first, whatever the order", lengths([day(2, "c"), day(0, nil), day(1, "bb")]), "0:-1 1:2 2:1")
  var backwards = (0..<42).map { day($0, full) }
  backwards.reverse()
  let sorted = describe(backwards, here: mac)
  expect("the last event is the one cut", "\(sorted[41].eventId ?? "-") \(sorted[41].notes?.utf16.count ?? -1)", "41 20001")
  let mixed = describe((0..<42).map { day($0, full) } + [day(42, "short"), day(43, String(repeating: "a", count: 20_000))], here: mac)
  expect("short notes stay whole over the budget", "\(mixed[42].notes ?? "-")", "short")
  expect("notes of 20,000 stay whole over the budget", length(mixed[43].notes), "20000")
  let wide = describe((0..<14).map { day($0, String(repeating: "\u{4F1A}", count: 200_000)) }, here: mac)
  expect("the budget counts bytes", wide.map { "\($0.notes?.utf16.count ?? -1)" }.suffix(2).joined(separator: " "), "200000 20001")
  func same(_ id: String, _ external: String, _ notes: String? = nil) -> (event: FakeEntry, series: Series?) {
    var event = plain
    event.entryId = id
    event.externalId = external
    event.notes = notes
    return (event, nil)
  }
  func order(_ entries: [(event: FakeEntry, series: Series?)]) -> String {
    describe(entries, here: mac).map { "\($0.eventId ?? "-")\($0.externalId ?? "-")" }.joined(separator: " ")
  }
  let three = [same("b", "1"), same("a", "2"), same("a", "1")]
  expect("equal starts in the order of the ids", order(three), "a1 a2 b1")
  expect("whatever the order", order(three.reversed()), "a1 a2 b1")
  let equal = (0..<42).map { same(String(format: "%02d", $0), "x", full) }
  expect("equal starts: the last id is the one cut",
    describe(equal.reversed(), here: mac).last.map { "\($0.eventId ?? "-") \($0.notes?.utf16.count ?? -1)" }, "41 20001")
  var undated = plain
  undated.firstMoment = nil
  undated.entryId = "none"
  expect("an event without start comes last", lengths([(undated, nil), day(0, "a")]), "0:1 none:-1")
  expect("the same the other way round", lengths([day(0, "a"), (undated, nil)]), "0:1 none:-1")

  // MARK: arguments

  func request(_ words: String...) -> String {
    do {
      let r = try eventsRequest(words[...])
      let ids = r.calendarIds.map { " " + $0.joined(separator: "+") } ?? ""
      return isoTime(r.from, in: zone("Etc/UTC")) + " " + isoTime(r.to, in: zone("Etc/UTC")) + ids
    } catch let failure as Failure {
      return failure.rawValue
    } catch { return "other" }
  }
  let (day1, day2) = ("2026-11-24T00:00:00Z", "2026-11-25T00:00:00.000Z")
  let window = "2026-11-24T00:00:00+00:00 2026-11-25T00:00:00+00:00"
  expect("window", request("--from", day1, "--to", day2), window)
  expect("any order", request("--to", day2, "--from", day1), window)
  expect("calendars", request("--from", day1, "--to", day2, "--calendars", "a,b"), window + " a+b")
  expect("no calendars named", request("--from", day1, "--to", day2, "--calendars", ""), window + " ")
  for (what, got) in [
    ("from after to", request("--from", day2, "--to", day1)),
    ("from equal to to", request("--from", day1, "--to", day1)),
    ("no arguments", request()), ("no to", request("--from", day1)), ("no from", request("--to", day2)),
    ("no value", request("--from", day1, "--to")), ("not a date", request("--from", "x", "--to", day2)),
    ("unknown name", request("--from", day1, "--to", day2, "--x", "y")),
    ("twice", request("--from", day1, "--to", day2, "--to", day2)),
  ] { expect(what, got, "bad-arguments") }
  // EventKit shortens a window over four years without a word. 1460 days is four years without a leap day.
  expect("1460 days", request("--from", "2026-01-01T00:00:00Z", "--to", "2029-12-31T00:00:00Z"),
    "2026-01-01T00:00:00+00:00 2029-12-31T00:00:00+00:00")
  expect("over 1460 days", request("--from", "2026-01-01T00:00:00Z", "--to", "2029-12-31T00:00:01Z"), "window-too-long")
  expect(
    "exit codes", Failure.allCases.map { "\($0.rawValue) \($0.exitCode)" }.joined(separator: ", "),
    "unknown-command 2, bad-arguments 2, window-too-long 2, needs-auth 3")

  // MARK: hotkey watch

  func keys(_ words: String...) -> String {
    do {
      let k = try hotkeyKeys(words[...])
      return "\(k.keyCode) \(k.modifiers)"
    } catch let failure as Failure {
      return failure.rawValue
    } catch { return "other" }
  }
  expect("control option D", keys("2", "6144"), "2 6144")
  expect("command shift V", keys("9", "768"), "9 768")
  expect("F13 alone", keys("105", "0"), "105 0")
  expect("F19 with shift", keys("80", "512"), "80 512")
  for (what, got) in [
    ("a letter alone", keys("2", "0")), ("a letter with shift alone", keys("2", "512")),
    ("an unknown modifier bit", keys("2", "6145")), ("caps lock", keys("2", "7168")),
    ("a code past the keyboard", keys("128", "6144")), ("not a number", keys("D", "6144")),
    ("a sign", keys("+2", "6144")), ("negative", keys("-2", "6144")), ("empty", keys("", "6144")),
    ("one argument", keys("2")), ("three arguments", keys("2", "6144", "1")), ("none", keys()),
    ("too large", keys("2", "99999999999")), ("other digits", keys("٢", "6144")),
  ] { expect("hotkey: \(what)", got, "bad-arguments") }
  expect("a first press is news", hotkeyChange(nil, true).map { String($0) }, "true")
  expect("a key held down says so once", hotkeyChange(true, true).map { String($0) }, nil)
  expect("a release is news", hotkeyChange(true, false).map { String($0) }, "false")

  // MARK: paste

  func refusal(_ trusted: Bool, _ secure: Bool) -> String? {
    pasteRefusal(trusted: trusted, secureInput: secure)?.rawValue
  }
  expect("paste: allowed", refusal(true, false), nil)
  expect("paste: not allowed", refusal(false, false), "not-trusted")
  expect("paste: not allowed and a password field", refusal(false, true), "not-trusted")
  expect("paste: a password field", refusal(true, true), "secure-input")
  expect("paste text", pasteText(Data("Olá, pessoal".utf8)), "Olá, pessoal")
  expect("paste text: empty", pasteText(Data()), nil)
  expect("paste text: not UTF-8", pasteText(Data([0xFF, 0xFE, 0x41])), nil)
  expect("paste text: a NUL", pasteText(Data("a\u{0}b".utf8)), nil)
  let atLimit = Data(String(repeating: "é", count: pasteLimit).utf8)
  let overLimit = Data(String(repeating: "a", count: pasteLimit + 1).utf8)
  expect("paste text: at the limit", pasteText(atLimit).map { String($0.count) }, String(pasteLimit))
  expect("paste text: over the limit", pasteText(overLimit), nil)

  final class FakeBoard: Board {
    var changeCount = 7
    var items: [[String: Data]] = [["public.utf8-plain-text": Data("before".utf8)]]
    func snapshot() -> [[String: Data]] { items }
    func put(_ text: String) -> Int {
      items = [["public.utf8-plain-text": Data(text.utf8)]]
      changeCount += 1
      return changeCount
    }
    func restore(_ saved: [[String: Data]]) {
      items = saved
      changeCount += 1
    }
  }
  func shown(_ board: FakeBoard) -> String? {
    guard let data = board.items.first?["public.utf8-plain-text"] else { return nil }
    return String(data: data, encoding: .utf8)
  }
  do {
    let board = FakeBoard()
    let saved = board.snapshot()
    let ours = board.put("dictated")
    expect("restore: ours", String(restoreIfOurs(board, saved, ours: ours)), "true")
    expect("restore: what was there before is back", shown(board), "before")
  }
  do {
    let board = FakeBoard()
    let saved = board.snapshot()
    let ours = board.put("dictated")
    _ = board.put("copied by the owner meanwhile")
    expect("restore: not ours any more", String(restoreIfOurs(board, saved, ours: ours)), "false")
    expect("restore: what was copied meanwhile stays", shown(board), "copied by the owner meanwhile")
  }
  do {
    let board = FakeBoard()
    board.items = [["public.utf8-plain-text": Data("s3cret".utf8), concealedTypeName: Data()]]
    let saved = board.snapshot()
    let ours = board.put("dictated")
    expect("restore: never a password", String(restoreIfOurs(board, saved, ours: ours)), "false")
    expect("restore: the dictated text stays instead", shown(board), "dictated")
  }

  // MARK: front window

  expect("title: Chrome", cleanTitle("Keynote 2026 - YouTube - Google Chrome"), "Keynote 2026 - YouTube")
  expect("title: Chrome with a profile", cleanTitle("Keynote - YouTube - Google Chrome - Ana (Work)"), "Keynote - YouTube")
  expect("title: Edge", cleanTitle("Demo day - Microsoft Edge"), "Demo day")
  expect("title: Edge's own space", cleanTitle("Demo day - Personal - Microsoft\u{200B} Edge"), "Demo day - Personal")
  expect("title: Firefox", cleanTitle("Talk — Mozilla Firefox"), "Talk")
  expect("title: an unread count", cleanTitle("(3) Weekly update - YouTube"), "Weekly update - YouTube")
  expect("title: a large count", cleanTitle("(99+) Inbox"), "Inbox")
  expect("title: a year is no count", cleanTitle("(2026) Review"), "(2026) Review")
  expect("title: lines", cleanTitle("  Part one\nPart two  "), "Part one Part two")
  expect("title: only the browser", cleanTitle(" - Google Chrome"), nil)
  expect("title: empty", cleanTitle("   "), nil)
  let longTitle = String(repeating: "x", count: 500)
  expect("title: long", cleanTitle(longTitle).map { String($0.count) }, String(windowTitleLimit))
  expect("title: a player's", cleanTitle("lecture-03.mp4"), "lecture-03.mp4")
  expect("address: https", webAddress("https://www.example.com/watch?v=1"), "https://www.example.com/watch?v=1")
  expect("address: http", webAddress("http://example.com"), "http://example.com")
  let tooLong: String = "https://example.com/" + String(repeating: "a", count: addressLimit)
  let notAddresses: [(String, String)] = [
    ("a file", "file:///Users/ana/a.mp4"), ("no host", "https://"), ("javascript", "javascript:alert(1)"),
    ("data", "data:text/html,x"), ("not an address", "not an address"), ("empty", ""), ("too long", tooLong),
  ]
  for (what, raw) in notAddresses { expect("address: \(what)", webAddress(raw), nil) }
  expect("address: none", webAddress(nil), nil)

  // MARK: the window of a call

  let panel = group([
    row("aaaa-1111", "Ana Souza", state: "mudo desativado", speaking: true),
    row("bbbb-2222", "Bia Lima", state: "mudo ativado", speaking: false),
    row("cccc-3333", "Rui Lima Neto", state: "organizador", speaking: false),
  ])
  let seen = callWindowFacts(roots: [call([panel])], known: [], most: 6000)
  expect("a call", "\(seen.inCall)", "true")
  expect("the rows of the panel", seen.people.map(\.name).joined(separator: ","), "Ana Souza,Bia Lima,Rui Lima Neto")
  expect("two forms", "\(Set(seen.people.map(\.form)).count)", "2")
  expect("who is not speaking has one form", "\(seen.people[1].form == seen.people[2].form)", "true")
  expect("who is speaking has the other", "\(seen.people[0].form == seen.people[1].form)", "false")
  expect("a key for each", "\(Set(seen.people.map(\.id)).count)", "3")
  let keysAndForms = seen.people.flatMap { [$0.id, $0.form] }
  expect(
    "keys and forms are short codes",
    "\(keysAndForms.allSatisfy { $0.count == 8 && $0.allSatisfy(\.isHexDigit) })", "true")
  expect("a key holds nothing of the id", "\(seen.people[0].id.contains("aaaa"))", "false")
  expect("no caption", seen.caption, nil)
  // The page is reached by more than one way: each person once.
  let twice = callWindowFacts(roots: [call([panel]), group([call([panel])])], known: [], most: 6000)
  expect("each person once", "\(twice.people.count)", "3")
  // No button to leave a call: not a call, whatever else is there.
  expect("not a call", "\(callWindowFacts(roots: [group([panel])], known: [], most: 6000).inCall)", "false")
  // A row whose label does not begin with its text, and one without an avatar, are not rows.
  var odd = row("dddd-4444", "Eva Dias", state: "mudo ativado", speaking: false)
  odd.kids[0].title = "Somebody else mudo ativado"
  var bare = row("eeee-5555", "Leo Reis", state: "mudo ativado", speaking: false)
  bare.kids[0].kids.removeFirst()
  let partly = callWindowFacts(roots: [call([group([odd, bare, panel.kids[1]])])], known: [], most: 6000)
  expect("rows that cannot be read are left out", partly.people.map(\.name).joined(separator: ","), "Bia Lima")
  // Initials on the avatar are a text of the row too, and the label begins with them: the name is the longest
  // text that the label begins with as whole words.
  var initialled = row("ffff-6666", "Ana", state: "mudo ativado", speaking: false)
  initialled.kids[0].kids[0].kids = [said("A")]
  var prefixed = row("abab-7777", "Ana Souza", state: "mudo ativado", speaking: false)
  prefixed.kids[0].kids.insert(group([said("Ana"), said("An")]), at: 0)
  let named = callWindowFacts(roots: [call([group([initialled, prefixed])])], known: [], most: 6000)
  expect("the name, not the initials before it", named.people.map(\.name).joined(separator: ","), "Ana,Ana Souza")
  // A label with a comma after the name is the same name; a longer word that begins like it is not.
  var comma = row("efef-9999", "Leo Reis", state: "organizador", speaking: false)
  comma.kids[0].title = "Leo Reis, organizador"
  var longer = row("fafa-0000", "Leo", state: "", speaking: false)
  longer.kids[0].title = "Leonor Reis"
  let worded = callWindowFacts(roots: [call([group([comma, longer])])], known: [], most: 6000)
  expect("a comma ends a name, a letter does not", worded.people.map(\.name).joined(separator: ","), "Leo Reis")
  // A name longer than the app takes, counted as the app counts, costs its own row and no other.
  let flags = String(repeating: "\u{1F1E7}\u{1F1F7}", count: 51)  // 51 flags: 51 characters, 204 units
  let longNamed = row("cdcd-8888", flags, state: "mudo ativado", speaking: false)
  let bounded = callWindowFacts(roots: [call([group([longNamed, panel.kids[1]])])], known: [], most: 6000)
  expect("a name too long for the app is no row", bounded.people.map(\.name).joined(separator: ","), "Bia Lima")
  // A menu is not walked into.
  let menu = FakeNode(role: "AXMenuBar", kids: [panel])
  expect("no row from a menu", "\(callWindowFacts(roots: [call([menu])], known: [], most: 6000).people.count)", "0")
  // The walk stops at its bound.
  expect("a bound on the walk", "\(callWindowFacts(roots: [call([panel])], known: [], most: 3).people.count)", "0")

  // Captions: the speaker of the newest one, only when the name is known. What was said never comes out.
  let secret = "the offer is nine hundred"
  let lines = captions([caption("Ana Souza", "good morning"), caption("Bia Lima", secret)])
  let byInvite = callWindowFacts(roots: [call([lines])], known: ["Bia Lima"], most: 6000)
  expect("the speaker of the newest caption", byInvite.caption, "Bia Lima")
  expect("no rows without the panel", "\(byInvite.people.count)", "0")
  let stranger = callWindowFacts(roots: [call([lines])], known: ["Ana Souza"], most: 6000)
  expect("a newest caption by nobody known says nothing", stranger.caption, nil)
  let withPanel = callWindowFacts(roots: [call([panel, lines])], known: [], most: 6000)
  expect("a name the panel listed is known", withPanel.caption, "Bia Lima")
  let echoed = captions([caption("Ana Souza", "Bia Lima")])
  expect(
    "what was said is itself a known name: not told",
    callWindowFacts(roots: [call([echoed])], known: ["Ana Souza", "Bia Lima"], most: 6000).caption, nil)
  let spoken = captions([caption("Somebody", "Bia Lima")])
  expect(
    "a known name that is the only one in the caption is taken for its speaker",
    callWindowFacts(roots: [call([spoken])], known: ["Bia Lima"], most: 6000).caption, "Bia Lima")
  let elsewhere = group([caption("Bia Lima", "a chat message")])
  expect(
    "a message that is no caption says nothing",
    callWindowFacts(roots: [call([elsewhere])], known: ["Bia Lima"], most: 6000).caption, nil)
  // A long meeting: hundreds of captions, more than is looked through from the top. The newest is still found.
  let many = captions((0..<700).map { caption("Ana Souza", "line \($0)") } + [caption("Bia Lima", "the last one")])
  expect(
    "the newest of very many captions",
    callWindowFacts(roots: [call([many])], known: ["Ana Souza", "Bia Lima"], most: 6000).caption, "Bia Lima")
  let encoder = JSONEncoder()
  let printed = [byInvite, stranger, withPanel].map { facts in
    String(
      data: (try? encoder.encode(
        WindowReadOutput(at: 1, people: facts.people.isEmpty ? nil : facts.people, caption: facts.caption))) ?? Data(),
      encoding: .utf8) ?? ""
  }.joined()
  expect("a line has the names", "\(printed.contains("Bia Lima"))", "true")
  expect("and no word that was said", "\(printed.contains("offer") || printed.contains("morning"))", "false")
  expect("nor the class of an avatar", "\(printed.contains("fui-") || printed.contains("orgid"))", "false")

  expect("names: a line of the app", knownNames(fromLine: #"{"names":["Ana Souza","  Bia   Lima "]}"#).sorted().joined(separator: ","), "Ana Souza,Bia Lima")
  expect("names: not a line", "\(knownNames(fromLine: "names").count)", "0")
  expect("names: other keys", "\(knownNames(fromLine: #"{"people":["Ana"]}"#).count)", "0")
  let tooLongName = String(repeating: "a", count: windowNameLimit + 1)
  expect("names: too long a name", "\(knownNames(fromLine: "{\"names\":[\"\(tooLongName)\",\"Ana\"]}").count)", "1")
  expect("a text on lines is one name", nameText(" Ana\n Souza "), "Ana Souza")

  // MARK: the People panel opened by this process

  // A call as Teams lays it out: the bar with its buttons, then the page. `log` takes every press of any element.
  let log = PressLog()
  func button(_ id: String, pressable: Bool = true) -> FakeNode {
    FakeNode(role: "AXButton", domId: id, presses: log, pressable: pressable)
  }
  func callBar(_ buttons: [FakeNode], _ parts: [FakeNode] = []) -> FakeNode {
    FakeNode(role: "AXWebArea", title: "A meeting", kids: [group(buttons), group(parts)])
  }
  let bar = [button("microphone-button"), button("roster-button"), button("hangup-button")]
  let closed = callBar(bar)
  let opened = callBar(bar, [panel])
  let noCall = FakeNode(role: "AXWebArea", title: "Chat", kids: [group([button("roster-button")])])
  /// Looks one after the other, three seconds apart from `from`: the codes each one gave.
  func looks(_ opener: inout PeopleOpener, _ trees: [FakeNode], wanted: Bool = true, from: Double = 0) -> String {
    trees.enumerated().map { at, tree in
      lookAtCall(
        roots: [tree], known: [], most: 6000, opener: &opener, wanted: wanted, now: from + Double(at) * 3
      ).notes.joined(separator: "+")
    }.joined(separator: ",")
  }

  // The cases down to the next mark are about which element is pressed and when a panel counts as open: their
  // openers wait for nothing before the first press. The waits are checked after them, with the real numbers.
  var once = PeopleOpener(firstSec: 0)
  expect("people: pressed when closed, then seen open", looks(&once, [closed, opened, opened]), "people-pressed,people-opened,")
  expect("people: only that button was pressed", log.ids.joined(separator: ","), "roster-button")
  expect("people: gone, and said how long it was open", looks(&once, [opened, closed, closed, closed], from: 12), ",people-gone-12s,,")
  expect("people: not pressed again in that call", "\(log.ids.count)", "1")
  // The call is not seen for 30 s (the owner left it), and another begins.
  expect("people: no call, nothing", looks(&once, [noCall, noCall], from: 24), ",")
  expect("people: a call seen again within 30 s is the same call", looks(&once, [closed], from: 40), "")
  expect("people: pressed again in a new call", looks(&once, [closed, opened], from: 80), "people-pressed,people-opened")
  expect("people: one press a call", log.ids.joined(separator: ","), "roster-button,roster-button")

  log.ids = []
  var slow = PeopleOpener(firstSec: 0)
  expect("people: not opened after two looks", looks(&slow, [closed, closed, closed, closed, opened]), "people-pressed,,people-not-opened,,")
  expect("people: and not tried again", "\(log.ids.count)", "1")

  log.ids = []
  var unasked = PeopleOpener(firstSec: 0)
  expect("people: not wanted, nothing", looks(&unasked, [closed, closed], wanted: false), ",")
  expect("people: nothing pressed unasked", "\(log.ids.count)", "0")
  expect("people: wanted later in the call, pressed then", looks(&unasked, [closed, opened], from: 6), "people-pressed,people-opened")

  // A panel that is open, or captions that are on, are the owner's from the first look: no wait for that.
  log.ids = []
  var theirs = PeopleOpener()
  expect("people: open already, the owner's", looks(&theirs, [opened, closed, closed]), "people-already-open,,")
  var searching = PeopleOpener()
  let unread = callBar(bar, [group([FakeNode(role: "AXTextField", domId: "roster-participants-search-input")])])
  expect("people: open with no row that can be read is open", looks(&searching, [unread, closed]), "people-already-open,")
  var headed = PeopleOpener()
  let heading = callBar(bar, [group([FakeNode(role: "AXHeading", domId: "roster-title-section-0")])])
  expect("people: a heading of the panel is the panel", looks(&headed, [heading]), "people-already-open")
  var captioned = PeopleOpener()
  let withCaptions = callBar(bar, [captions([caption("Bia Lima", "good morning")])])
  expect("people: captions on, nothing pressed", looks(&captioned, [withCaptions, closed, closed]), "people-captions-on,,")
  expect("people: none of these pressed anything", "\(log.ids.count)", "0")

  var elsewhere2 = PeopleOpener(firstSec: 0)
  expect("people: not a call, not pressed", looks(&elsewhere2, [noCall, noCall]), ",")
  var noButton = PeopleOpener(firstSec: 0)
  let barOnly = callBar([button("microphone-button"), button("hangup-button")])
  expect("people: no button yet, then it is there", looks(&noButton, [barOnly, barOnly, closed, opened]), ",,people-pressed,people-opened")
  expect("people: pressed once it was there", log.ids.joined(separator: ","), "roster-button")

  log.ids = []
  var inMenu = PeopleOpener(firstSec: 0)
  let menu2 = callBar(
    [button("hangup-button"), button("roster-button-extra"), FakeNode(role: "AXMenu", kids: [button("roster-button")])])
  expect("people: a button of that id in a menu, or of a longer id, is not the button", looks(&inMenu, [menu2, menu2]), ",")
  var asItem = PeopleOpener(firstSec: 0)
  let item = callBar([button("hangup-button"), FakeNode(role: "AXMenuItem", domId: "roster-button", presses: log)])
  expect("people: an item of a menu with that very id is not the button either", looks(&asItem, [item, item]), ",")
  expect("people: nothing else is ever pressed", "\(log.ids.count)", "0")
  var twoButtons = PeopleOpener(firstSec: 0)
  let doubled = callBar(bar + [button("roster-button")])
  expect("people: two of them, one press", looks(&twoButtons, [doubled]), "people-pressed")
  expect("people: the first", "\(log.ids.count)", "1")
  let pairOfButtons = callBar([
    button("hangup-button"), FakeNode(role: "AXButton", title: "first", domId: "roster-button"),
    FakeNode(role: "AXButton", title: "second", domId: "roster-button"),
  ])
  expect("people: of two in one window, the first in the order of the page", callWindowLook(roots: [pairOfButtons], known: [], most: 6000).button?.title, "first")

  log.ids = []
  var stuck = PeopleOpener(firstSec: 0)
  let dead = callBar([button("roster-button", pressable: false), button("hangup-button")])
  expect("people: a press that cannot be made is said, and not tried again", looks(&stuck, [dead, dead, closed]), "people-press-failed,,")
  expect("people: and nothing was pressed", "\(log.ids.count)", "0")

  // The button that ends the call in one window, an element with the People button's id in another: not the call's.
  log.ids = []
  var apart = PeopleOpener(firstSec: 0)
  let callOnly = callBar([button("microphone-button"), button("hangup-button")])
  let page = FakeNode(role: "AXWebArea", title: "A page", kids: [group([button("roster-button")])])
  let twoWindows = callWindowLook(roots: [page, callOnly], known: [], most: 6000)
  expect("people: an element of that id in another window is not the button", twoWindows.button?.domId, nil)
  expect("people: though it is a call", "\(twoWindows.facts.inCall)", "true")
  expect(
    "people: so nothing is pressed there",
    (0..<2).map { at in
      lookAtCall(roots: [page, callOnly], known: [], most: 6000, opener: &apart, wanted: true, now: Double(at) * 3)
        .notes.joined()
    }.joined(separator: ","), ",")
  expect("people: nothing at all", "\(log.ids.count)", "0")
  let ownWindow = callWindowLook(roots: [page, closed], known: [], most: 6000)
  expect("people: the call's own button is found beside such a page", ownWindow.button?.domId, "roster-button")
  var beside = PeopleOpener(firstSec: 0)
  _ = lookAtCall(roots: [page, closed], known: [], most: 6000, opener: &beside, wanted: true, now: 0)
  expect("people: and it is the one of the call that is pressed, once", log.ids.joined(separator: ","), "roster-button")

  // A look that stopped at its bound did not see everything: it says nothing of the panel, and presses nothing.
  log.ids = []
  var cut = PeopleOpener(firstSec: 0)
  let crowded = callBar(bar, [group((0..<40).map { _ in group([said("x")]) }), panel])
  expect("people: a look cut short is not whole", "\(callWindowLook(roots: [crowded], known: [], most: 30).facts.whole)", "false")
  expect("people: a whole look is", "\(callWindowLook(roots: [crowded], known: [], most: 6000).facts.whole)", "true")
  expect(
    "people: a look cut short presses nothing, though it found no panel",
    (0..<3).map { at in
      lookAtCall(roots: [crowded], known: [], most: 30, opener: &cut, wanted: true, now: Double(at) * 3).notes.joined()
    }.joined(separator: ","), ",,")
  expect("people: nothing pressed by it", "\(log.ids.count)", "0")
  var shortSighted = PeopleOpener(firstSec: 0)
  _ = looks(&shortSighted, [closed, opened])
  expect(
    "people: nor does a look cut short say that an open panel is gone",
    lookAtCall(roots: [crowded], known: [], most: 30, opener: &shortSighted, wanted: true, now: 6).notes.joined(), "")
  expect("people: the next whole look still knows it open", looks(&shortSighted, [opened, closed], from: 9), ",people-gone-9s")

  // MARK: the panel is opened late, for two minutes, and closed again

  /// Looks every three seconds from `from` up to `to`, all at one tree: the codes that were given, without the
  /// looks that gave none, each with its second.
  func watch(
    _ opener: inout PeopleOpener, _ tree: FakeNode, from: Int, to: Int, wanted: Bool = true, allowed: Bool = true,
    most: Int = 6000
  ) -> String {
    stride(from: from, through: to, by: 3).compactMap { at -> String? in
      let notes = lookAtCall(
        roots: [tree], known: [], most: most, opener: &opener, wanted: wanted, allowed: allowed, now: Double(at)
      ).notes
      return notes.isEmpty ? nil : "\(at):\(notes.joined(separator: "+"))"
    }.joined(separator: ",")
  }
  /// The app says no from the first thing the helper said of the panel (peopleOnce.ts): every look after the
  /// first press is one the app does not want a press at.
  let no = false

  // The wait before the first press, the two minutes, the press that closes.
  log.ids = []
  var late = PeopleOpener()
  expect("stretch: nothing is pressed in the first 30 s of a call", watch(&late, closed, from: 0, to: 27), "")
  expect("stretch: nothing at all", "\(log.ids.count)", "0")
  expect("stretch: pressed once the call was seen for 30 s", watch(&late, closed, from: 30, to: 30), "30:people-pressed")
  expect("stretch: and seen open", watch(&late, opened, from: 33, to: 150, wanted: no), "33:people-opened")
  expect("stretch: one press so far", "\(log.ids.count)", "1")
  expect("stretch: closed by a press two minutes after it opened, with nothing said yet", watch(&late, opened, from: 153, to: 153, wanted: no), "")
  expect("stretch: of the same button", log.ids.joined(separator: ","), "roster-button,roster-button")
  expect("stretch: gone at the next look", watch(&late, closed, from: 156, to: 240, wanted: no), "156:people-closed")
  expect("stretch: and the call is settled: two presses in all", "\(log.ids.count)", "2")
  expect("stretch: opened by the owner later, it is theirs and stays", watch(&late, opened, from: 243, to: 600, wanted: no), "")
  expect("stretch: still two presses", "\(log.ids.count)", "2")

  log.ids = []
  var stays = PeopleOpener()
  _ = watch(&stays, closed, from: 0, to: 30)
  _ = watch(&stays, opened, from: 33, to: 153, wanted: no)
  expect("stretch: a panel that does not go is given two looks, and said", watch(&stays, opened, from: 156, to: 400, wanted: no), "159:people-not-closed")
  expect("stretch: and not pressed a second time to close", "\(log.ids.count)", "2")

  // A panel that Teams closed right after it opened (measured: 3 s) is pressed open again, three presses at most.
  log.ids = []
  var flaky = PeopleOpener()
  _ = watch(&flaky, closed, from: 0, to: 30)
  expect("again: opened", watch(&flaky, opened, from: 33, to: 33, wanted: no), "33:people-opened")
  expect("again: gone 3 s later, and pressed again 30 s after that", watch(&flaky, closed, from: 36, to: 66, wanted: no), "36:people-gone-3s,66:people-pressed")
  expect("again: not sooner", "\(log.ids.count)", "2")
  expect("again: opened", watch(&flaky, opened, from: 69, to: 69, wanted: no), "69:people-opened")
  expect("again: gone again, pressed a third time", watch(&flaky, closed, from: 72, to: 102, wanted: no), "72:people-gone-3s,102:people-pressed")
  expect("again: opened", watch(&flaky, opened, from: 105, to: 105, wanted: no), "105:people-opened")
  expect("again: gone a third time, and that is all", watch(&flaky, closed, from: 108, to: 600, wanted: no), "108:people-gone-3s")
  expect("again: never a fourth press", "\(log.ids.count)", "3")

  log.ids = []
  var second = PeopleOpener()
  _ = watch(&second, closed, from: 0, to: 30)
  _ = watch(&second, opened, from: 33, to: 33, wanted: no)
  _ = watch(&second, closed, from: 36, to: 66, wanted: no)
  expect("again: the second press held", watch(&second, opened, from: 69, to: 186, wanted: no), "69:people-opened")
  expect("again: closed two minutes after that opening", watch(&second, opened, from: 189, to: 189, wanted: no), "")
  expect("again: three presses: open, open, close", "\(log.ids.count)", "3")
  expect("again: and gone", watch(&second, closed, from: 192, to: 300, wanted: no), "192:people-closed")

  log.ids = []
  var between = PeopleOpener()
  _ = watch(&between, closed, from: 0, to: 30)
  _ = watch(&between, opened, from: 33, to: 33, wanted: no)
  _ = watch(&between, closed, from: 36, to: 48, wanted: no)
  expect("again: open before the next press, the owner opened it: theirs", watch(&between, opened, from: 51, to: 400, wanted: no), "51:people-already-open")
  expect("again: neither pressed open again nor ever closed", "\(log.ids.count)", "1")
  var betweenCaptions = PeopleOpener()
  _ = watch(&betweenCaptions, closed, from: 0, to: 30)
  _ = watch(&betweenCaptions, opened, from: 33, to: 33, wanted: no)
  _ = watch(&betweenCaptions, closed, from: 36, to: 48, wanted: no)
  expect("again: captions on before the next press, left closed", watch(&betweenCaptions, withCaptions, from: 51, to: 400, wanted: no), "51:people-captions-on")

  // The owner's switch is asked at every press that opens: turned off, nothing more is opened.
  log.ids = []
  var switchedOff = PeopleOpener()
  _ = watch(&switchedOff, closed, from: 0, to: 30)
  _ = watch(&switchedOff, opened, from: 33, to: 33, wanted: no)
  expect("switch: gone at once, and the switch is turned off before the next press: none", watch(&switchedOff, closed, from: 36, to: 300, wanted: no, allowed: false), "36:people-gone-3s")
  expect("switch: one press in all", "\(log.ids.count)", "1")
  expect("switch: turned on again in that call, still none", watch(&switchedOff, closed, from: 303, to: 600, wanted: no) + "/\(log.ids.count)", "/1")
  log.ids = []
  var offWhileOpen = PeopleOpener()
  _ = watch(&offWhileOpen, closed, from: 0, to: 30)
  _ = watch(&offWhileOpen, opened, from: 33, to: 150, wanted: no, allowed: false)
  expect("switch: turned off while the panel is open, the panel is still closed after its two minutes", watch(&offWhileOpen, opened, from: 153, to: 153, wanted: no, allowed: false) + "/\(log.ids.count)", "/2")
  expect("switch: and it went", watch(&offWhileOpen, closed, from: 156, to: 156, wanted: no, allowed: false), "156:people-closed")
  var offFirst = PeopleOpener()
  log.ids = []
  expect("switch: the first press asks the app's word for this call, whatever the switch says", watch(&offFirst, closed, from: 0, to: 60, wanted: false, allowed: true) + "/\(log.ids.count)", "/0")

  // A press that is long overdue is not made: the button was not there when it was due.
  log.ids = []
  var overdue = PeopleOpener()
  _ = watch(&overdue, closed, from: 0, to: 30)
  _ = watch(&overdue, opened, from: 33, to: 33, wanted: no)
  _ = watch(&overdue, closed, from: 36, to: 36, wanted: no)
  expect("overdue: no button when the press is due, nor for 30 s after", watch(&overdue, barOnly, from: 39, to: 96, wanted: no), "")
  expect("overdue: the button is back, and nothing is pressed any more", watch(&overdue, closed, from: 99, to: 300, wanted: no) + "/\(log.ids.count)", "/1")
  log.ids = []
  var lateButton = PeopleOpener()
  _ = watch(&lateButton, closed, from: 0, to: 30)
  _ = watch(&lateButton, opened, from: 33, to: 33, wanted: no)
  _ = watch(&lateButton, closed, from: 36, to: 36, wanted: no)
  _ = watch(&lateButton, barOnly, from: 39, to: 90, wanted: no)
  expect("overdue: the button back within those 30 s is pressed", watch(&lateButton, closed, from: 93, to: 93, wanted: no), "93:people-pressed")
  var cutOverdue = PeopleOpener()
  _ = watch(&cutOverdue, closed, from: 0, to: 30)
  _ = watch(&cutOverdue, opened, from: 33, to: 33, wanted: no)
  _ = watch(&cutOverdue, closed, from: 36, to: 36, wanted: no)
  _ = watch(&cutOverdue, crowded, from: 39, to: 96, wanted: no, most: 30)
  log.ids = []
  expect("overdue: no whole look until 30 s after it was due, nothing pressed", watch(&cutOverdue, closed, from: 99, to: 300, wanted: no) + "/\(log.ids.count)", "/0")

  // The owner's hand wins: a panel that goes away later than 10 s after it opened is not pressed again.
  log.ids = []
  var byHand = PeopleOpener()
  _ = watch(&byHand, closed, from: 0, to: 30)
  _ = watch(&byHand, opened, from: 33, to: 42, wanted: no)
  expect("hand: closed by the owner 12 s after it opened", watch(&byHand, closed, from: 45, to: 300, wanted: no), "45:people-gone-12s")
  expect("hand: not opened again", "\(log.ids.count)", "1")
  expect("hand: opened by the owner again, never closed here", watch(&byHand, opened, from: 303, to: 600, wanted: no), "")
  expect("hand: one press in all", "\(log.ids.count)", "1")
  var edge = PeopleOpener()
  _ = watch(&edge, closed, from: 0, to: 30)
  _ = watch(&edge, opened, from: 33, to: 39, wanted: no)
  expect("hand: gone 9 s after it opened is Teams", watch(&edge, closed, from: 42, to: 72, wanted: no), "42:people-gone-9s,72:people-pressed")

  // A panel that is in use when the two minutes end is left open.
  log.ids = []
  let typed = callBar(
    bar, [panel, group([FakeNode(role: "AXTextField", value: "an", domId: "roster-participants-search-input")])])
  let blank = callBar(
    bar, [panel, group([FakeNode(role: "AXTextField", value: "  ", domId: "roster-participants-search-input")])])
  expect("use: a text in the search field is told", "\(callWindowLook(roots: [typed], known: [], most: 6000).facts.searching)", "true")
  expect("use: spaces are no text", "\(callWindowLook(roots: [blank], known: [], most: 6000).facts.searching)", "false")
  expect("use: nor is no field", "\(callWindowLook(roots: [opened], known: [], most: 6000).facts.searching)", "false")
  var inUse = PeopleOpener()
  _ = watch(&inUse, closed, from: 0, to: 30)
  _ = watch(&inUse, opened, from: 33, to: 150, wanted: no)
  expect("use: the owner searches the panel when it would be closed: left open", watch(&inUse, typed, from: 153, to: 400, wanted: no), "153:people-left-open")
  expect("use: and never pressed after", "\(log.ids.count)", "1")
  var emptyField = PeopleOpener()
  _ = watch(&emptyField, closed, from: 0, to: 30)
  _ = watch(&emptyField, blank, from: 33, to: 153, wanted: no)
  expect("use: an empty search field does not keep it open", watch(&emptyField, closed, from: 156, to: 156, wanted: no), "156:people-closed")

  // What cannot be done or seen at the time to close.
  log.ids = []
  var cannotClose = PeopleOpener()
  let deadOpen = callBar([button("roster-button", pressable: false), button("hangup-button")], [panel])
  _ = watch(&cannotClose, closed, from: 0, to: 30)
  _ = watch(&cannotClose, opened, from: 33, to: 150, wanted: no)
  expect("close: a press that cannot be made is said, and not tried again", watch(&cannotClose, deadOpen, from: 153, to: 300, wanted: no), "153:people-press-failed")
  expect("close: one press, the one that opened", "\(log.ids.count)", "1")
  var blind = PeopleOpener()
  _ = watch(&blind, closed, from: 0, to: 30)
  _ = watch(&blind, opened, from: 33, to: 150, wanted: no)
  expect("close: a look cut short closes nothing", watch(&blind, crowded, from: 153, to: 159, wanted: no, most: 30), "")
  expect("close: nothing pressed by it", "\(log.ids.count)", "2")
  expect("close: the next whole look does", watch(&blind, opened, from: 162, to: 162, wanted: no) + "/\(log.ids.count)", "/3")
  var noBar = PeopleOpener()
  let openNoButton = callBar([button("microphone-button"), button("hangup-button")], [panel])
  _ = watch(&noBar, closed, from: 0, to: 30)
  _ = watch(&noBar, opened, from: 33, to: 150, wanted: no)
  log.ids = []
  expect("close: without the button nothing is pressed", watch(&noBar, openNoButton, from: 153, to: 159, wanted: no) + "/\(log.ids.count)", "/0")
  expect("close: and with it again, it is", watch(&noBar, opened, from: 162, to: 162, wanted: no) + "/\(log.ids.count)", "/1")

  // The call is over while the panel is open: the next call starts over, wait and all.
  log.ids = []
  var twoCalls = PeopleOpener()
  _ = watch(&twoCalls, closed, from: 0, to: 30)
  _ = watch(&twoCalls, opened, from: 33, to: 60, wanted: no)
  expect("calls: the call is gone, nothing said", watch(&twoCalls, noCall, from: 63, to: 93, wanted: no), "")
  expect("calls: a new call waits 30 s again", watch(&twoCalls, closed, from: 96, to: 123), "")
  expect("calls: then it is pressed", watch(&twoCalls, closed, from: 126, to: 126), "126:people-pressed")
  expect("calls: a press a call", "\(log.ids.count)", "2")
  var unwanted = PeopleOpener()
  expect("calls: not wanted, never pressed", watch(&unwanted, closed, from: 0, to: 300, wanted: false), "")

  // The watch ends (the recording stopped): a panel this process opened is closed, and no other.
  log.ids = []
  var ending = PeopleOpener()
  _ = watch(&ending, closed, from: 0, to: 30)
  _ = watch(&ending, opened, from: 33, to: 60, wanted: no)
  expect("end: it is this process's own", "\(ending.mine)", "true")
  let ended = lookAtEnd(roots: [opened], known: [], most: 6000, opener: &ending)
  expect("end: an open panel of its own is pressed closed", "\(ended.pressed) \(ended.notes.count) \(log.ids.joined(separator: ","))", "true 0 roster-button,roster-button")
  let endedTwice = lookAtEnd(roots: [opened], known: [], most: 6000, opener: &ending)
  expect("end: once", "\(endedTwice.pressed) \(log.ids.count)", "false 2")
  log.ids = []
  var endWaiting = PeopleOpener()
  _ = watch(&endWaiting, closed, from: 0, to: 30)
  expect("end: pressed and shown, though not yet seen open: closed too", "\(lookAtEnd(roots: [opened], known: [], most: 6000, opener: &endWaiting).pressed)", "true")
  var endNotShown = PeopleOpener()
  _ = watch(&endNotShown, closed, from: 0, to: 30)
  log.ids = []
  expect("end: pressed and not shown: nothing to close", "\(lookAtEnd(roots: [closed], known: [], most: 6000, opener: &endNotShown).pressed) \(log.ids.count)", "false 0")
  var endTheirs = PeopleOpener()
  _ = watch(&endTheirs, opened, from: 0, to: 60)
  expect("end: the owner's panel is not this process's", "\(endTheirs.mine)", "false")
  expect("end: and is left open", "\(lookAtEnd(roots: [opened], known: [], most: 6000, opener: &endTheirs).pressed) \(log.ids.count)", "false 0")
  var endEarly = PeopleOpener()
  _ = watch(&endEarly, closed, from: 0, to: 12)
  expect("end: nothing was pressed yet, and the owner opened it: left open", "\(lookAtEnd(roots: [opened], known: [], most: 6000, opener: &endEarly).pressed) \(log.ids.count)", "false 0")
  var endByHand = PeopleOpener()
  _ = watch(&endByHand, closed, from: 0, to: 30)
  _ = watch(&endByHand, opened, from: 33, to: 42, wanted: no)
  _ = watch(&endByHand, closed, from: 45, to: 45, wanted: no)
  log.ids = []
  expect("end: closed by the owner and opened by them again: left open", "\(lookAtEnd(roots: [opened], known: [], most: 6000, opener: &endByHand).pressed) \(log.ids.count)", "false 0")
  var endDone = PeopleOpener()
  _ = watch(&endDone, closed, from: 0, to: 30)
  _ = watch(&endDone, opened, from: 33, to: 153, wanted: no)
  _ = watch(&endDone, closed, from: 156, to: 156, wanted: no)
  log.ids = []
  expect("end: closed by this process already, opened by the owner since: left open", "\(lookAtEnd(roots: [opened], known: [], most: 6000, opener: &endDone).pressed) \(log.ids.count)", "false 0")
  func open60() -> PeopleOpener {
    var opener = PeopleOpener()
    _ = watch(&opener, closed, from: 0, to: 30)
    _ = watch(&opener, opened, from: 33, to: 60, wanted: no)
    return opener
  }
  log.ids = []
  var endInUse = open60()
  let leftInUse = lookAtEnd(roots: [typed], known: [], most: 6000, opener: &endInUse)
  expect("end: in use, left open and said", "\(leftInUse.pressed) \(leftInUse.notes.joined()) \(log.ids.count)", "false people-left-open 1")
  var endDead = open60()
  let failedEnd = lookAtEnd(roots: [deadOpen], known: [], most: 6000, opener: &endDead)
  expect("end: a press that cannot be made is said", "\(failedEnd.pressed) \(failedEnd.notes.joined())", "false people-press-failed")
  log.ids = []
  var endCut = open60()
  // The panel and the button are within reach of the look, the rest of the window is not.
  let deep = (0..<12).reduce(group((0..<1000).map { _ in said("x") })) { inner, _ in group([inner]) }
  let crowdedBehind = callBar(bar, [panel, deep])
  let cutLook = callWindowLook(roots: [crowdedBehind], known: [], most: 200)
  expect("end: such a look sees the panel and the button, and is not whole", "\(cutLook.facts.peopleOpen) \(cutLook.button != nil) \(cutLook.facts.whole)", "true true false")
  expect("end: a look cut short closes nothing", "\(lookAtEnd(roots: [crowdedBehind], known: [], most: 200, opener: &endCut).pressed) \(log.ids.count)", "false 1")
  var endNoCall = open60()
  let panelElsewhere = FakeNode(role: "AXWebArea", title: "Chat", kids: [group([button("roster-button")]), group([panel])])
  expect("end: not in a call, nothing pressed", "\(lookAtEnd(roots: [panelElsewhere], known: [], most: 6000, opener: &endNoCall).pressed) \(log.ids.count)", "false 2")
  var endOtherWindow = open60()
  let panelOnly = FakeNode(role: "AXWebArea", title: "A page", kids: [group([button("roster-button")]), group([panel])])
  expect("end: the button of another window is not pressed", "\(lookAtEnd(roots: [panelOnly, callOnly], known: [], most: 6000, opener: &endOtherWindow).pressed) \(log.ids.count)", "false 3")
  expect("end: after the press, a panel that went", endNote(callWindowLook(roots: [closed], known: [], most: 6000).facts), "people-closed")
  expect("end: one that did not", endNote(callWindowLook(roots: [opened], known: [], most: 6000).facts), "people-not-closed")
  expect("end: a look cut short says neither", endNote(callWindowLook(roots: [crowded], known: [], most: 30).facts), nil)

  let glance = callWindowLook(roots: [opened], known: [], most: 6000)
  expect("people: the walk says the panel is open", "\(glance.facts.peopleOpen) \(glance.facts.captionsOn)", "true false")
  expect("people: and gives the button", glance.button?.domId, "roster-button")
  expect("people: closed, captions on", {
    let f = callWindowLook(roots: [withCaptions], known: [], most: 6000).facts
    return "\(f.peopleOpen) \(f.captionsOn)"
  }(), "false true")

  expect("orders: open", opensPeople(fromLine: #"{"names":["Ana Souza"],"openPeople":true}"#).map { "\($0)" }, "true")
  expect("orders: do not open", opensPeople(fromLine: #"{"names":[],"openPeople":false}"#).map { "\($0)" }, "false")
  expect("orders: not said", opensPeople(fromLine: #"{"names":["Ana Souza"]}"#).map { "\($0)" }, nil)
  expect("orders: not a line", opensPeople(fromLine: "openPeople").map { "\($0)" }, nil)
  expect("orders: not a yes or no", opensPeople(fromLine: #"{"openPeople":"yes"}"#).map { "\($0)" }, nil)
  expect("orders: the switch on", allowsPeople(fromLine: #"{"names":[],"openPeople":false,"peopleAllowed":true}"#).map { "\($0)" }, "true")
  expect("orders: the switch off", allowsPeople(fromLine: #"{"names":[],"openPeople":false,"peopleAllowed":false}"#).map { "\($0)" }, "false")
  expect("orders: the switch not said", allowsPeople(fromLine: #"{"names":[],"openPeople":true}"#).map { "\($0)" }, nil)
  expect("orders: the switch, not a yes or no", allowsPeople(fromLine: #"{"peopleAllowed":1}"#).map { "\($0)" }, nil)
  expect("orders: the names of such a line", knownNames(fromLine: #"{"names":["Ana Souza"],"openPeople":true}"#).joined(), "Ana Souza")
  expect(
    "a note is a code",
    String(data: (try? JSONEncoder().encode(WindowNoteOutput(note: "people-opened"))) ?? Data(), encoding: .utf8),
    #"{"note":"people-opened"}"#)
  expect("no text is no name", nameText("  "), nil)

  for line in failures { print("FAIL \(line.prefix(200))") }
  print("\(checks - failures.count) of \(checks) checks passed")
  return failures.isEmpty ? 0 : 1
}
