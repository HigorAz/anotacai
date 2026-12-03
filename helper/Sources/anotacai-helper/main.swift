import Foundation

// Every command prints one JSON object on stdout, errors included, and nothing on stderr.

struct ErrorOutput: Encodable {
  let error: String
}

func emit(_ value: some Encodable) {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  // Only strings, numbers and booleans are encoded, so this cannot fail.
  guard var data = try? encoder.encode(value) else { exit(1) }
  data.append(0x0A)
  try? FileHandle.standardOutput.write(contentsOf: data)
}

let arguments = Array(CommandLine.arguments.dropFirst())
do {
  switch (arguments.first, arguments.dropFirst().first, arguments.count) {
  case ("calendar", "status", 2): emit(calendarStatus())
  case ("calendar", "request", 2): emit(await calendarRequest())
  case ("calendar", "list", 2): emit(try calendarList())
  case ("calendar", "events", _): emit(try calendarEvents(eventsRequest(arguments.dropFirst(2))))
  case ("mic", "watch", 2): micWatch()
  case ("teams", "watch", 2): teamsWatch()
  case ("hotkey", "watch", 4): hotkeyWatch(try hotkeyKeys(arguments.dropFirst(2)))
  case ("paste", nil, 1): emit(try paste())
  case ("accessibility", "status", 2): emit(accessibilityStatus())
  case ("accessibility", "request", 2): emit(accessibilityRequest())
  case ("front-window", nil, 1): emit(frontWindow())
  case ("selftest", nil, 1): exit(selfTest())
  default: throw Failure.unknownCommand
  }
} catch let failure as Failure {
  emit(ErrorOutput(error: failure.rawValue))
  exit(failure.exitCode)
}
