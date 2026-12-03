import Foundation

// Pure functions, checked by `anotacai-helper selftest`.

/// `2026-11-24T15:00:00-03:00`: the wall clock of a zone, with its offset at that instant.
func isoTime(_ date: Date, in zone: TimeZone) -> String {
  // Old local times have offsets with seconds, which ISO 8601 cannot write.
  let minutes = zone.secondsFromGMT(for: date) / 60
  let wall = parts(date.addingTimeInterval(TimeInterval(minutes * 60)), in: TimeZone(secondsFromGMT: 0)!)
  let size = abs(minutes)
  return day(wall)
    + String(format: "T%02d:%02d:%02d", wall.hour!, wall.minute!, wall.second!)
    + String(format: "%@%02d:%02d", minutes < 0 ? "-" : "+", size / 60, size % 60)
}

/// `2026-11-24`: the day a date falls on in a zone.
func isoDay(_ date: Date, in zone: TimeZone) -> String {
  day(parts(date, in: zone))
}

/// The first day after an all-day event. EventKit ends one at 23:59:59 of its last day, or at the next midnight.
func exclusiveEndDay(start: Date, end: Date, in zone: TimeZone) -> String {
  let days = gregorian(zone)
  if end > start && days.startOfDay(for: end) == end { return isoDay(end, in: zone) }
  // Noon, since a day can be 23 or 25 hours long and can lack its midnight.
  let noon = days.date(bySettingHour: 12, minute: 0, second: 0, of: end) ?? end
  return isoDay(days.date(byAdding: .day, value: 1, to: noon) ?? noon, in: zone)
}

/// A time with offset as `--from` and `--to` take it, with or without fractions of a second.
func parseTime(_ text: String) -> Date? {
  let reader = ISO8601DateFormatter()
  if let date = reader.date(from: text) { return date }
  reader.formatOptions.insert(.withFractionalSeconds)
  return reader.date(from: text)
}

/// The address in a participant URL: `mailto:` or a path ending in one, as Exchange may write. Otherwise nil.
func email(fromURL text: String?) -> String? {
  guard let text, !text.isEmpty else { return nil }
  if let body = text.dropping(prefix: "mailto:") {
    return address(String(body.prefix { $0 != "?" }))
  }
  return mayBeHalf(text) ? nil : lastAddress(text)
}

/// Whether what stands before the address in a URL may be a part of it, as in `x/ana@example.com`, or another
/// address or a host. Only a plain path of folders is none of these.
func mayBeHalf(_ text: String?) -> Bool {
  guard let text, text.dropping(prefix: "mailto:") == nil, lastAddress(text) != nil else { return false }
  let before = text.split(separator: "/").dropLast().joined(separator: "/")
  if before.isEmpty && !text.hasPrefix("//") { return false }
  guard text.hasPrefix("/"), !text.hasPrefix("//"), let folders = before.removingPercentEncoding else { return true }
  return folders.contains { $0 == "@" || $0 == ":" }
}

/// The address that the last part of a path is. A scheme means something else: `invalid:nomail`, `urn:...`.
private func lastAddress(_ text: String) -> String? {
  let last = text.split(separator: "/").last.map(String.init) ?? ""
  let found = last.dropping(prefix: "smtp:") ?? last
  return found.contains(":") ? nil : address(found)
}

/// The identifier of the series, from the identifier of one of its moved occurrences.
func seriesIdentifier(_ identifier: String) -> String {
  identifier.replacingOccurrences(of: "/RID=[0-9]+$", with: "", options: .regularExpression)
}

private func address(_ text: String) -> String? {
  guard let plain = text.removingPercentEncoding else { return nil }
  let halves = plain.split(separator: "@", omittingEmptySubsequences: false)
  guard halves.count == 2, halves.allSatisfy({ !$0.isEmpty }),
    !plain.contains(where: { $0.isWhitespace || $0 == "," || $0 == ";" })
  else { return nil }
  return plain
}

private func gregorian(_ zone: TimeZone) -> Calendar {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = zone
  return calendar
}

private func parts(_ date: Date, in zone: TimeZone) -> DateComponents {
  gregorian(zone).dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
}

private func day(_ parts: DateComponents) -> String {
  String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
}

extension String {
  fileprivate func dropping(prefix: String) -> String? {
    lowercased().hasPrefix(prefix) ? String(dropFirst(prefix.count)) : nil
  }
}
