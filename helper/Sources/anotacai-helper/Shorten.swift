import Foundation

// Cutting long texts without ever leaving a part of an address, which could open the wrong meeting.
// Checked by `anotacai-helper selftest`. Sizes are in UTF-16 units, and no cut is inside a character.
//
// The texts come from strangers, so nothing here may take long on 8 MB of anything. Finding where one
// character ends can mean reading all of it, or all flags before it, so it is done a few times per cut.
//
// Accepted: an address with Chinese, Japanese or similar letters in it can be cut after them; a colon written
// as `&#058;` or another way not among the marks is not seen; what is glued to an address, such as an inline
// image of 330 KB, is left out with it. Comments are looked for in tags too, unlike in src/core/calendar/html.ts.

/// The start of a text.
func shortened(_ text: String?, to limit: Int) -> String? {
  guard let text, text.utf16.count > limit else { return text }
  let units = utf16(text)
  return string(units[..<headEnd(units, limit)])
}

/// Both ends of a text, with a line break between them. Only a text that is too long loses its HTML comments:
/// cut open, one would hide what follows it.
func ends(of text: String?, _ size: Int) -> String? {
  guard let text, text.utf16.count > 2 * size else { return text }
  let units = withoutComments(utf16(text))
  guard units.count > 2 * size else { return string(units[...]) }
  return string(units[..<headEnd(units, size)]) + "\n" + string(units[tailStart(units, size)...])
}

/// The bytes a text takes in the output.
func jsonSize(_ text: String) -> Int {
  text.utf8.reduce(0) { size, byte in
    switch byte {
    case 0x22, 0x5C, 0x08, 0x09, 0x0A, 0x0C, 0x0D: size + 2
    case 0..<0x20: size + 6
    default: size + 1
    }
  }
}

/// A copy in one go. EventKit hands over strings that are slow to read one by one.
private func utf16(_ text: String) -> [UInt16] {
  let source = text as NSString
  return [UInt16](unsafeUninitializedCapacity: source.length) { buffer, count in
    count = source.length
    if let start = buffer.baseAddress { source.getCharacters(start, range: NSRange(location: 0, length: count)) }
  }
}

private func string(_ units: ArraySlice<UInt16>) -> String {
  String(decoding: units, as: UTF16.self)
}

/// Each comment that ends becomes a space, as in src/core/calendar/html.ts. `--!>` and `<!-->` end one too.
private func withoutComments(_ units: [UInt16]) -> [UInt16] {
  let (open, dash, bang, close) = (Array("<!--".utf16), Array("-".utf16)[0], Array("!".utf16)[0], Array(">".utf16)[0])
  func end(from start: Int) -> Int? {
    var at = start
    while at + 2 < units.count {
      if units[at] == dash && units[at + 1] == dash {
        if units[at + 2] == close { return at + 3 }
        if units[at + 2] == bang && at + 3 < units.count && units[at + 3] == close { return at + 4 }
      }
      at += 1
    }
    return nil
  }
  var out: [UInt16] = []
  var kept = 0
  var at = 0
  while at + open.count <= units.count {
    guard units[at] == open[0], units[at + 1] == open[1], units[at + 2] == open[2], units[at + 3] == open[3]
    else {
      at += 1
      continue
    }
    guard let next = end(from: at + 2) else { break }  // none ends after this one either
    out += units[kept..<at]
    out.append(0x20)
    kept = next
    at = next
  }
  return kept == 0 ? units : out + units[kept...]
}

// Both cuts are at white space. Only a run without any that is longer than the limit, such as Chinese
// or Japanese text, is cut between two characters, and then an address at that place is left out whole.

private func headEnd(_ units: [UInt16], _ limit: Int) -> Int {
  // Whether a character ends at a place depends on what is before it and one scalar after it.
  let characters = Characters(units, 0..<min(units.count, limit + 2))
  let cut = characters.start(at: limit)
  if cut == 0 || isSpace(units[cut]) || isSpace(units[characters.start(before: cut)]) { return cut }
  let run = stretch(units, around: cut, atMost: limit) { !isSpace($0) }
  if run.count <= limit { return characters.start(at: run.lowerBound) }
  let token = stretch(units, around: cut, where: mayBeInAddress)
  return isAddress(units[token]) ? characters.start(at: token.lowerBound) : cut
}

private func tailStart(_ units: [UInt16], _ limit: Int) -> Int {
  // From the last place before the cut where a character surely starts: nothing before it matters.
  var first = units.count - limit - 1
  while first > 0, !surelyStarts(units, first) { first -= 1 }
  let characters = Characters(units, first..<units.count)
  let (cut, before) = characters.firstStart(after: units.count - limit)
  if isSpace(units[before]) { return cut }
  let run = stretch(units, around: cut, atMost: limit) { !isSpace($0) }
  if run.count <= limit { return characters.start(after: run.upperBound) }
  let token = stretch(units, around: cut, where: mayBeInAddress)
  return isAddress(units[token]) ? characters.start(after: token.upperBound) : cut
}

/// Where characters begin in a part of a text.
private struct Characters {
  private let text: String
  private let first: Int

  init(_ units: [UInt16], _ part: Range<Int>) {
    text = string(units[part])
    first = part.lowerBound
  }

  /// The start of the character a place is in.
  func start(at place: Int) -> Int {
    let index = index(place)
    return index == text.endIndex ? place : offset(text.index(before: text.index(after: index)))
  }

  /// The place, or where the next character starts if it is inside one.
  func start(after place: Int) -> Int {
    let index = index(place)
    if index == text.endIndex { return place }
    let next = text.index(after: index)
    return offset(text.index(before: next)) == place ? place : offset(next)
  }

  /// The same, with the start of the character before it, in one pass from the start of the part.
  func firstStart(after place: Int) -> (start: Int, before: Int) {
    let target = index(place)
    var (before, start) = (text.startIndex, text.startIndex)
    while start < target { (before, start) = (start, text.index(after: start)) }
    return (offset(start), offset(before))
  }

  /// The start of the character that ends at the start of another one.
  func start(before place: Int) -> Int {
    offset(text.index(before: index(place)))
  }

  private func index(_ place: Int) -> String.Index {
    text.utf16.index(text.startIndex, offsetBy: place - first)
  }

  private func offset(_ index: String.Index) -> Int {
    first + text.utf16.distance(from: text.startIndex, to: index)
  }
}

/// What lies on both sides of a place and passes a test. With `atMost`, it stops growing once it is longer.
private func stretch(
  _ units: [UInt16], around place: Int, atMost: Int = .max, where test: (UInt16) -> Bool
) -> Range<Int> {
  var start = place
  var end = place
  while start > 0, end - start <= atMost, test(units[start - 1]) { start -= 1 }
  while end < units.count, end - start <= atMost, test(units[end]) { end += 1 }
  return start..<end
}

/// A letter or sign that joins nothing before it, after one that joins nothing behind it. The signs that do,
/// such as U+0600, are all from U+0600 on.
private func surelyStarts(_ units: [UInt16], _ place: Int) -> Bool {
  isPlain(units[place]) && (units[place - 1] < 0x0600 || isPlain(units[place - 1]))
}

/// ASCII, Latin letters and Chinese characters.
private func isPlain(_ unit: UInt16) -> Bool {
  (0x20..<0x7F).contains(unit) || (0xC0..<0x0250).contains(unit) || (0x4E00...0x9FFF).contains(unit)
}

/// White space as Unicode has it. None of it needs two units.
private func isSpace(_ unit: UInt16) -> Bool {
  switch unit {
  case 0x20, 0x09...0x0D: true
  case 0..<0x85: false
  case 0x85, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000: true
  default: false
  }
}

/// Not white space, and not a letter of a script written without spaces: those run on around an address.
private func mayBeInAddress(_ unit: UInt16) -> Bool {
  !isSpace(unit) && (unit < 0x0E00 || (0x1E00..<0x2000).contains(unit))
}

// `&#58;` is an escaped colon. The hosts are those of src/core/calendar/links.ts, which takes them without https.
private let marks = [
  "://", "&#58;", "&#x3a;", "teams.microsoft.com", "teams.cloud.microsoft", "teams.live.com", "zoom.us",
  "meet.google.com", "webex.com",
]

private let markUnits = marks.map { Array($0.utf16) }

private func isAddress(_ token: ArraySlice<UInt16>) -> Bool {
  let lower = { (unit: UInt16) in (0x41...0x5A).contains(unit) ? unit + 0x20 : unit }
  var starts = [Bool](repeating: false, count: 128)
  for mark in markUnits { starts[Int(mark[0])] = true }
  return token.indices.contains { at in
    let unit = Int(lower(token[at]))
    return unit < 128 && starts[unit]
      && markUnits.contains { mark in
        at + mark.count <= token.endIndex && mark.indices.allSatisfy { mark[$0] == lower(token[at + $0]) }
      }
  }
}
