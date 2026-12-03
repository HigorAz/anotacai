import Foundation

/// Codes are stable: src/core/calendar/providers/eventkit.ts reads them.
enum Failure: String, Error, CaseIterable {
  case unknownCommand = "unknown-command"
  case badArguments = "bad-arguments"
  case windowTooLong = "window-too-long"
  case needsAuth = "needs-auth"

  var exitCode: Int32 { self == .needsAuth ? 3 : 2 }
}

struct EventsRequest {
  let from: Date
  let to: Date
  let calendarIds: [String]?
}

// EventKit shortens a window over four years without saying so. Four years without a leap day, to be safe.
private let longestWindow: TimeInterval = 4 * 365 * 86_400

/// The arguments of `calendar events`.
func eventsRequest(_ arguments: ArraySlice<String>) throws -> EventsRequest {
  let given = try options(arguments, ["--from", "--to", "--calendars"])
  guard let from = given["--from"].flatMap(parseTime), let to = given["--to"].flatMap(parseTime), from < to
  else { throw Failure.badArguments }
  guard to.timeIntervalSince(from) <= longestWindow else { throw Failure.windowTooLong }
  return EventsRequest(
    from: from, to: to,
    calendarIds: given["--calendars"].map { $0.split(separator: ",").map(String.init) })
}

/// `--name value` pairs. Each name at most once, and only the known ones.
private func options(_ arguments: ArraySlice<String>, _ known: Set<String>) throws -> [String: String] {
  var found: [String: String] = [:]
  var rest = arguments
  while let name = rest.popFirst() {
    guard known.contains(name), found[name] == nil, let value = rest.popFirst() else {
      throw Failure.badArguments
    }
    found[name] = value
  }
  return found
}
