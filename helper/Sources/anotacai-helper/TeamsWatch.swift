import AppKit
import ApplicationServices
import CryptoKit
import Foundation

// `teams watch`: while it runs, who the window of a Microsoft Teams call shows as speaking, a line each time it
// was looked at and there was something to read: `{"at":<ms>,"people":[{"id","name","form"}],"caption":"<name>"}`.
//
// people: the rows of the People panel while it is open: the participant's name and the form of the avatar,
// which is one of two, of which one follows who speaks (the app tells which, core/transcript/callWindow.ts).
// caption: with live captions on, the name of whoever spoke the newest caption, and only when that text is a
// name this run already knows: one the app handed in (the people on the invite) or one the panel listed.
// No word of a caption, and no other text of the window, ever leaves this process.
//
// It needs Accessibility (`accessibility status`) and switches on the screen reader mode of Teams, without which
// Teams gives no page content. The app writes lines of JSON to stdin,
// `{"names":["Ana Souza"],"openPeople":true,"peopleAllowed":true}`: the names it knows, whether this process may
// open the People panel of the call that is on (nothing was done about it yet), and whether the owner's switch
// for that is on at all. It closes stdin when it stops the watch or when it is gone.
//
// One element is ever pressed, and only when the app said `openPeople`: the People button of the call bar
// (`roster-button`), to open the panel for a while in a call when it is closed and captions are off, and once
// more to close the panel this process opened (PeopleOpener). Measured in two calls (2026-12-01): with the panel
// closed and captions off the window holds nothing about the other participants, so without it the owner had to
// open the panel by hand in every call; and the owner does not want it open for a whole call (2026-12-03). What
// was done is said in a line of its own, `{"note":"people-opened"}`: a code, never a name.

/// What is read from one element of an accessibility tree. Checked by `selftest` with made up trees.
protocol WindowNode {
  var role: String? { get }
  var title: String? { get }
  var value: String? { get }
  var domId: String? { get }
  var classes: [String] { get }
  var kids: [Self] { get }
  /// Presses the element as a click would, without the pointer. False when it could not be.
  func press() -> Bool
}

struct WindowPersonOutput: Encodable, Equatable {
  let id: String
  let name: String
  let form: String
}

struct WindowReadOutput: Encodable {
  let at: Int64
  let people: [WindowPersonOutput]?
  let caption: String?
}

/// What this process did about the People panel: a code.
struct WindowNoteOutput: Encodable {
  let note: String
}

struct CallWindowFacts: Equatable {
  var inCall = false
  var people: [WindowPersonOutput] = []
  var caption: String?
  /// The People panel is open: a row, a heading of its groups or its search field is there, whether or not a
  /// row could be read.
  var peopleOpen = false
  /// Live captions are on: their header is there.
  var captionsOn = false
  /// The search field of the People panel holds a text: somebody is using the panel.
  var searching = false
  /// The walk reached everything there was: it did not stop at its bound. Only then does a panel that was not
  /// found say that it is closed.
  var whole = true
}

let hangUpId = "hangup-button"
let rosterItemPrefix = "calling-roster-item-"
let rosterAvatarPrefix = "roster-avatar-img-"
let captionsHeaderId = "captions-panel-dismiss-button"
/// The button of the call bar that opens and closes the People panel: the one element that is ever pressed.
let rosterButtonId = "roster-button"
let rosterSearchId = "roster-participants-search-input"
let rosterSectionPrefix = "roster-title-section-"
/// After a press the panel is given this many looks to show, or to go, and a call that is not seen for this long
/// is over.
let peopleWaitLooks = 2
let peopleCallGoneSec = 30.0
/// A call is seen for this long before the panel is first pressed open. Measured in one call (2026-12-03): a
/// press 4 s after the owner joined opened the panel and Teams closed it 3 s later; one 41 minutes in held.
let peopleFirstSec = 30.0
/// A panel that went away sooner than this after it opened was closed by Teams and not by the owner: it is
/// pressed open again after peopleAgainSec, and there are at most peoplePressesMost such presses in a call.
let peopleStuckSec = 10.0
let peopleAgainSec = 30.0
let peoplePressesMost = 3
/// The panel is left open this long and then closed by a press of the same button: the owner does not want it
/// open for the call (2026-12-03), and two minutes are what they chose.
let peopleOpenSec = 120.0
/// From the end of its input this process lives at most this long, whatever it is doing.
let endMostSec = 1.8
let captionClassPrefix = "fui-ChatMessageCompact"
/// A name is no longer than this (the app refuses a longer one), and a call's panel has no more rows.
let windowNameLimit = 200
let windowPeopleLimit = 300
/// How far up from the captions' header their list is looked for, and how much of a row or a caption is read.
let captionsClimb = 4
let rowReach = 80
/// How much under the captions' header is looked through for the captions themselves.
let captionsReach = 1500

/// A short key that says nothing of what it was made from.
func shortKey(_ text: String) -> String {
  SHA256.hash(data: Data(text.utf8)).prefix(4).map { String(format: "%02x", $0) }.joined()
}

/// A text of the window as a name is compared: on one line, single spaces, nothing around it. Counted as the app
/// counts (UTF-16 units): a name the app would refuse is no name here, so one long name costs one row and not
/// the whole look.
func nameText(_ raw: String?) -> String? {
  guard let raw else { return nil }
  let text = raw.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
  return text.isEmpty || text.utf16.count > windowNameLimit ? nil : text
}

/// The elements under a node in the order of the page, itself first, at most `most` of them.
func inOrder<N: WindowNode>(_ node: N, most: Int) -> [N] {
  var found: [N] = []
  var stack: [N] = [node]
  while let next = stack.popLast(), found.count < most {
    found.append(next)
    stack.append(contentsOf: next.kids.reversed())
  }
  return found
}

/// Whether a label begins with these words as whole words: it is them, or what follows them is no letter and no
/// digit (a space, a comma).
func beginsWithWords(_ label: String, _ words: String) -> Bool {
  guard label.hasPrefix(words) else { return false }
  guard let next = label.dropFirst(words.count).first else { return true }
  return !next.isLetter && !next.isNumber
}

/// A row of the People panel: the participant's name and the form of the avatar. Nil when either is not there, or
/// when the row's own label does not begin with that name (then it is not known what the text is).
func rosterRow<N: WindowNode>(_ item: N) -> WindowPersonOutput? {
  guard let id = item.domId, id.hasPrefix(rosterItemPrefix) else { return nil }
  let inside = inOrder(item, most: rowReach).dropFirst()
  // The row's own label is the name and then its state in words of the language: the name is the longest text
  // inside the row that the label begins with, whole words of it (initials on an avatar are a text too).
  guard let label = nameText(item.title),
    let name = inside.filter({ $0.role == "AXStaticText" }).compactMap({ nameText($0.value) })
      .filter({ beginsWithWords(label, $0) })
      .max(by: { $0.utf16.count < $1.utf16.count }),
    let avatar = inside.first(where: { $0.domId?.hasPrefix(rosterAvatarPrefix) == true })
  else { return nil }
  return WindowPersonOutput(
    id: shortKey(String(id.dropFirst(rosterItemPrefix.count))), name: name,
    form: shortKey(avatar.classes.joined(separator: ".")))
}

/// The last caption under an element, in the order of the page: looked for from the end, so that a long list of
/// captions costs no more than a short one and the newest is never out of reach.
func lastCaption<N: WindowNode>(under node: N, most: Int) -> N? {
  var stack: [N] = [node]
  var seen = 0
  while let next = stack.popLast(), seen < most {
    seen += 1
    if next.classes.contains(where: { $0.hasPrefix(captionClassPrefix) }) { return next }
    stack.append(contentsOf: next.kids)  // the last child is looked at first
  }
  return nil
}

/// The name of whoever spoke the newest caption under this element, when it is a name that is known; nil when the
/// element holds no captions, or the newest one is by nobody known. Only a known name is ever returned: a
/// caption has the speaker's name and what was said as texts of their own, and the one that is a known name is
/// the speaker (when what was said is itself somebody else's name, there are two, and then it is not told).
func captionSpeaker<N: WindowNode>(under node: N, known: Set<String>, most: Int) -> (found: Bool, name: String?) {
  guard let newest = lastCaption(under: node, most: most) else { return (false, nil) }
  let texts = inOrder(newest, most: rowReach).filter { $0.role == "AXStaticText" }.compactMap { nameText($0.value) }
  let names = Set(texts.filter { known.contains($0) })
  return (true, names.count == 1 ? names.first : nil)
}

/// What a walk of the window's trees finds: whether it is a call, the rows of the People panel (each person
/// once: the page is reached by more than one way), and the speaker of the newest caption if known.
func callWindowFacts<N: WindowNode>(roots: [N], known: Set<String>, most: Int) -> CallWindowFacts {
  callWindowLook(roots: roots, known: known, most: most).facts
}

/// The same walk, and with it the People button of the call bar when it was reached: the first element with
/// exactly that id, never one inside a menu, and only under a root (a window, or the page in focus) that also
/// holds the button that ends the call. A page elsewhere in Teams that gives an element of its own that id is
/// not the call.
func callWindowLook<N: WindowNode>(roots: [N], known: Set<String>, most: Int) -> (facts: CallWindowFacts, button: N?) {
  var facts = CallWindowFacts()
  var buttons: [Int: N] = [:]
  var callRoots: Set<Int> = []
  var seen = 0
  // Breadth first, each element with the way up from it: the captions are looked for from their header upwards.
  var queue: [(node: N, up: [N], root: Int)] = roots.enumerated().map { ($1, [], $0) }
  var at = 0
  var headers: [[N]] = []
  while at < queue.count, seen < most {
    let (node, up, root) = queue[at]
    at += 1
    seen += 1
    if node.role?.hasPrefix("AXMenu") == true { continue }
    if node.domId == hangUpId {
      facts.inCall = true
      callRoots.insert(root)
    }
    if node.domId == rosterButtonId, buttons[root] == nil { buttons[root] = node }
    if let id = node.domId,
      id.hasPrefix(rosterItemPrefix) || id.hasPrefix(rosterSectionPrefix) || id == rosterSearchId
    {
      facts.peopleOpen = true
      if id == rosterSearchId, node.value?.contains(where: { !$0.isWhitespace }) == true { facts.searching = true }
    }
    if node.domId == captionsHeaderId {
      headers.append(up)
      facts.captionsOn = true
    }
    if let row = rosterRow(node) {
      if facts.people.count < windowPeopleLimit, !facts.people.contains(where: { $0.id == row.id }) {
        facts.people.append(row)
      }
      continue  // nothing else is looked for inside a row
    }
    // A caption is looked at from its header, never walked into here: a long meeting has many of them.
    if node.classes.contains(where: { $0.hasPrefix(captionClassPrefix) }) { continue }
    let above = Array((up + [node]).suffix(captionsClimb + 1))
    queue.append(contentsOf: node.kids.map { ($0, above, root) })
  }
  facts.whole = at >= queue.count
  let button = callRoots.sorted().lazy.compactMap { buttons[$0] }.first
  let names = known.union(facts.people.map(\.name))
  for up in headers {
    for ancestor in up.reversed() {
      let (found, name) = captionSpeaker(under: ancestor, known: names, most: min(most, captionsReach))
      if found {
        facts.caption = name
        break
      }
    }
    if facts.caption != nil { break }
  }
  return (facts, button)
}

/// What this process does about the People panel of a call, look after look. Once the call was seen for
/// peopleFirstSec: pressed open when the app wants it, the panel is closed and captions are off; the panel is
/// waited for (peopleWaitLooks); one that goes away within peopleStuckSec was closed by Teams and is pressed open
/// again after peopleAgainSec (peoplePressesMost presses at most); one that stays is closed by a press of the same
/// button after peopleOpenSec, and waited for to go. A panel that goes away later than peopleStuckSec was closed
/// by the owner, or another took its place: nothing more is pressed until that call is over (peopleCallGoneSec
/// without it). A panel the owner had open, or captions that were on, settle the call the same way: it is the
/// owner's then, and never closed here.
struct PeopleOpener {
  private enum State: Equatable {
    case noCall
    /// In a call and the panel not open by this process: pressed open at `after`, with `presses` made before.
    case fresh(after: Double, presses: Int)
    case waiting(looks: Int, presses: Int)
    case open(since: Double, presses: Int)
    case closing(looks: Int)
    case done
  }
  private var state = State.noCall
  private var lastInCall: Double?
  private let firstSec: Double

  /// `firstSec`: how long a call is seen before the first press (peopleFirstSec; the self-test gives its own).
  init(firstSec: Double = peopleFirstSec) { self.firstSec = firstSec }

  /// The panel is this process's own now: it pressed it open, and neither closed it nor saw it go.
  var mine: Bool {
    switch state {
    case .waiting, .open: true
    default: false
    }
  }

  /// What to do at this look: whether to press the button now, and what to say of it (a code). `now`: seconds
  /// of a clock that does not jump. `whole`: the look reached everything; one that did not says nothing of the
  /// panel, so nothing is pressed or concluded from it. `searching`: the panel's search field holds a text.
  /// `wanted`: the app lets the panel of this call be opened; `allowed`: the owner's switch is on.
  mutating func next(
    inCall: Bool, peopleOpen: Bool, captionsOn: Bool, searching: Bool, hasButton: Bool, wanted: Bool, allowed: Bool,
    whole: Bool, now: Double
  ) -> (press: Bool, note: String?) {
    if let last = lastInCall, now - last >= peopleCallGoneSec { state = .noCall }
    guard inCall else { return (false, nil) }
    lastInCall = now
    if state == .noCall { state = .fresh(after: now + firstSec, presses: 0) }
    guard whole else { return (false, nil) }
    switch state {
    case .fresh(let after, let presses):
      // The first press needs the app's word for this call. One after a panel that did not stay had it: the app
      // takes the call as settled from the first thing said of it (peopleOnce.ts) and says no from then on. So
      // such a press asks for the owner's switch alone, and with the switch off nothing more is opened. Nor is
      // one made that is long overdue (the button was not there, or no look was whole): the owner has moved on.
      if presses > 0, !allowed || now >= after + peopleAgainSec {
        state = .done
        return (false, nil)
      }
      guard presses > 0 || wanted else { return (false, nil) }
      if peopleOpen {
        state = .done
        return (false, "people-already-open")
      }
      if captionsOn {
        state = .done
        return (false, "people-captions-on")
      }
      guard now >= after, hasButton else { return (false, nil) }
      state = .waiting(looks: 0, presses: presses + 1)
      return (true, "people-pressed")
    case .waiting(let looks, let presses):
      if peopleOpen {
        state = .open(since: now, presses: presses)
        return (false, "people-opened")
      }
      if looks + 1 >= peopleWaitLooks {
        state = .done
        return (false, "people-not-opened")
      }
      state = .waiting(looks: looks + 1, presses: presses)
      return (false, nil)
    case .open(let since, let presses):
      guard peopleOpen else {
        let again = now - since < peopleStuckSec && presses < peoplePressesMost
        state = again ? .fresh(after: now + peopleAgainSec, presses: presses) : .done
        return (false, "people-gone-\(Int(now - since))s")
      }
      guard now - since >= peopleOpenSec else { return (false, nil) }
      if searching {
        state = .done
        return (false, "people-left-open")
      }
      guard hasButton else { return (false, nil) }
      state = .closing(looks: 0)
      return (true, nil)
    case .closing(let looks):
      if !peopleOpen {
        state = .done
        return (false, "people-closed")
      }
      if looks + 1 >= peopleWaitLooks {
        state = .done
        return (false, "people-not-closed")
      }
      state = .closing(looks: looks + 1)
      return (false, nil)
    case .done, .noCall:
      return (false, nil)
    }
  }

  /// Nothing more is tried in this call: a press could not be made, or the watch ends.
  mutating func settle() { state = .done }
}

/// One look at the window and what is done about its People panel: the facts, and the codes of what was done.
func lookAtCall<N: WindowNode>(
  roots: [N], known: Set<String>, most: Int, opener: inout PeopleOpener, wanted: Bool, allowed: Bool = true,
  now: Double
) -> (facts: CallWindowFacts, notes: [String]) {
  let (facts, button) = callWindowLook(roots: roots, known: known, most: most)
  let step = opener.next(
    inCall: facts.inCall, peopleOpen: facts.peopleOpen, captionsOn: facts.captionsOn, searching: facts.searching,
    hasButton: button != nil, wanted: wanted, allowed: allowed, whole: facts.whole, now: now)
  var notes = step.note.map { [$0] } ?? []
  if step.press, button?.press() != true {
    opener.settle()
    notes = ["people-press-failed"]
  }
  return (facts, notes)
}

/// The last look, when the app ends the watch (the recording stopped): a panel this process opened and that is
/// still open is closed, so that none is left open by a recording that was short. Whether it was pressed, and
/// what there is to say without waiting. Never a panel that is not this process's own, and not one in use.
func lookAtEnd<N: WindowNode>(
  roots: [N], known: Set<String>, most: Int, opener: inout PeopleOpener
) -> (pressed: Bool, notes: [String]) {
  guard opener.mine else { return (false, []) }
  let (facts, button) = callWindowLook(roots: roots, known: known, most: most)
  guard facts.inCall, facts.whole, facts.peopleOpen, let button else { return (false, []) }
  opener.settle()
  if facts.searching { return (false, ["people-left-open"]) }
  return button.press() ? (true, []) : (false, ["people-press-failed"])
}

/// What a look after that press says: the panel went, or it did not. Nothing from a look that was not whole.
func endNote(_ facts: CallWindowFacts) -> String? {
  guard facts.whole else { return nil }
  return facts.peopleOpen ? "people-not-closed" : "people-closed"
}

/// Whether the app lets this process open the People panel, from one line of its input: `{"openPeople":true}`.
/// Nil when the line does not say.
func opensPeople(fromLine line: String) -> Bool? { peopleOrders(fromLine: line)?.openPeople }

/// Whether the owner's switch for opening the panel is on, from one line of the app's input:
/// `{"peopleAllowed":true}`. Nil when the line does not say.
func allowsPeople(fromLine line: String) -> Bool? { peopleOrders(fromLine: line)?.peopleAllowed }

private struct PeopleOrders: Decodable {
  let openPeople: Bool?
  let peopleAllowed: Bool?
}
private func peopleOrders(fromLine line: String) -> PeopleOrders? {
  guard let data = line.data(using: .utf8) else { return nil }
  return try? JSONDecoder().decode(PeopleOrders.self, from: data)
}

/// The names the app hands in, from one line of its input: `{"names":[...]}`. Nothing for anything else.
func knownNames(fromLine line: String) -> Set<String> {
  struct Names: Decodable { let names: [String] }
  guard let data = line.data(using: .utf8), let found = try? JSONDecoder().decode(Names.self, from: data) else {
    return []
  }
  return Set(found.names.prefix(windowPeopleLimit).compactMap { nameText($0) })
}

// MARK: - The window itself

private let teamsBundle = "com.microsoft.teams2"
private let wantedAttributes = ["AXRole", "AXTitle", "AXValue", "AXDOMIdentifier", "AXDOMClassList", "AXChildren"]

/// An element of another app's window, read in one message when it is first asked about.
private final class AXNode: WindowNode {
  let element: AXUIElement
  private var read: [Any?]?
  init(_ element: AXUIElement) { self.element = element }

  private var values: [Any?] {
    if let read { return read }
    var got: CFArray?
    var found: [Any?] = Array(repeating: nil, count: 6)
    if AXUIElementCopyMultipleAttributeValues(element, wantedAttributes as CFArray, [], &got) == .success,
      let list = got as? [Any], list.count == 6
    {
      // An attribute that is not there comes as an error value, which is an AXValue.
      found = list.map { CFGetTypeID($0 as CFTypeRef) == AXValueGetTypeID() ? nil : $0 }
    }
    read = found
    return found
  }
  private var children: [AXNode]?
  var role: String? { values[0] as? String }
  var title: String? { values[1] as? String }
  var value: String? { values[2] as? String }
  var domId: String? { values[3] as? String }
  var classes: [String] { values[4] as? [String] ?? [] }
  /// Made once: an element that is looked at again (a row, the captions) is not asked about again.
  var kids: [AXNode] {
    if let children { return children }
    let made = (values[5] as? [AXUIElement] ?? []).map(AXNode.init)
    children = made
    return made
  }
  func press() -> Bool { AXUIElementPerformAction(element, kAXPressAction as CFString) == .success }
}

private func axAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

/// The outermost web page above an element, if it is in one.
private func topPage(from start: AXUIElement) -> AXUIElement? {
  var page: AXUIElement?
  var current: AXUIElement? = start
  var steps = 0
  while let element = current, steps < 90 {
    if (axAttribute(element, "AXRole") as? String) == "AXWebArea" { page = element }
    let up = axAttribute(element, "AXParent")
    current = up.flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    steps += 1
  }
  return page
}

/// Touched only on its queue.
private final class TeamsWatcher: @unchecked Sendable {
  let queue = DispatchQueue(label: "anotacai.teamswatch")
  var known: Set<String> = []
  var saidUntrusted = false
  var switched: pid_t = 0
  /// The app's word, by its input: false until it says otherwise, so nothing is pressed unasked.
  var openPeople = false
  /// The owner's switch, by the app's input: false until it says otherwise.
  var allowPeople = false
  var opener = PeopleOpener()
  /// How many elements a look walks at most.
  let walkMost = 6000

  /// The windows of Teams and its page in focus, as trees to walk. Nil when Teams does not run, when this
  /// process may not look (said once), or when Teams has no window.
  private func roots() -> [AXNode]? {
    // Whether Teams runs needs no permission; without it there is nothing to ask for.
    guard let teams = NSRunningApplication.runningApplications(withBundleIdentifier: teamsBundle).first else {
      return nil
    }
    guard AXIsProcessTrusted() else {
      if !saidUntrusted { emit(ErrorOutput(error: "not-trusted")) }
      saidUntrusted = true
      return nil
    }
    saidUntrusted = false
    let pid = teams.processIdentifier
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.4)
    guard let windows = axAttribute(app, "AXWindows") as? [AXUIElement], !windows.isEmpty else { return nil }
    // Without the screen reader mode Teams gives its window frame and no page. Once for each start of Teams.
    if switched != pid, (axAttribute(app, "AXEnhancedUserInterface") as? Bool) != true {
      AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }
    switched = pid
    var roots = windows
    if let focused = axAttribute(app, "AXFocusedUIElement"), CFGetTypeID(focused) == AXUIElementGetTypeID(),
      let page = topPage(from: focused as! AXUIElement)
    {
      roots.append(page)
    }
    return roots.map(AXNode.init)
  }

  func look() {
    guard let roots = roots() else { return }
    let (facts, notes) = lookAtCall(
      roots: roots, known: known, most: walkMost, opener: &opener, wanted: openPeople, allowed: allowPeople,
      now: ProcessInfo.processInfo.systemUptime)
    for note in notes { emit(WindowNoteOutput(note: note)) }
    guard facts.inCall, !facts.people.isEmpty || facts.caption != nil else { return }
    known.formUnion(facts.people.map(\.name))
    emit(
      WindowReadOutput(
        at: Int64(Date().timeIntervalSince1970 * 1000), people: facts.people.isEmpty ? nil : facts.people,
        caption: facts.caption))
  }

  /// The app ended the watch: a panel this process opened is closed before it goes (lookAtEnd), and after a
  /// moment it is looked at once more to say whether it went. The app waits a little for this (teamsWatch/mac.ts).
  func end() {
    guard opener.mine, let roots = roots() else { return }
    var (pressed, notes) = lookAtEnd(roots: roots, known: known, most: walkMost, opener: &opener)
    if !pressed, notes.isEmpty, opener.mine {
      // Pressed open a moment ago and not shown yet, or a look that was cut short: looked at once more.
      Thread.sleep(forTimeInterval: 0.7)
      guard let again = self.roots() else { return }
      (pressed, notes) = lookAtEnd(roots: again, known: known, most: walkMost, opener: &opener)
    }
    for note in notes { emit(WindowNoteOutput(note: note)) }
    guard pressed else { return }
    Thread.sleep(forTimeInterval: 0.7)
    guard let after = self.roots() else { return }
    let facts = callWindowLook(roots: after, known: known, most: walkMost).facts
    if facts.inCall, let note = endNote(facts) { emit(WindowNoteOutput(note: note)) }
  }
}

func teamsWatch() -> Never {
  // For every element this process asks about, not only the app's own: a window that does not answer costs
  // a fraction of a second, not the default of seconds, for each element of the walk.
  AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.4)
  let watcher = TeamsWatcher()
  let timer = DispatchSource.makeTimerSource(queue: watcher.queue)
  timer.schedule(deadline: .now(), repeating: .seconds(3), leeway: .milliseconds(200))
  timer.setEventHandler { watcher.look() }
  timer.resume()
  // The app says which names it knows, a line at a time, and closes stdin when it stops the watch or is gone.
  DispatchQueue.global().async {
    while let line = readLine() {
      let names = knownNames(fromLine: line)
      let open = opensPeople(fromLine: line)
      let allowed = allowsPeople(fromLine: line)
      watcher.queue.async {
        watcher.known.formUnion(names)
        if let open { watcher.openPeople = open }
        if let allowed { watcher.allowPeople = allowed }
      }
    }
    // The app ended the watch, or is gone: a panel this process opened is not left open. Whatever Teams does
    // meanwhile (a window that answers slowly, element after element), this process is gone before the app
    // would end it (teamsWatch/mac.ts END_GRACE_MS), also when the app is no longer there to do so.
    DispatchQueue.global().asyncAfter(deadline: .now() + endMostSec) { exit(0) }
    watcher.queue.sync { watcher.end() }
    exit(0)
  }
  dispatchMain()
}
