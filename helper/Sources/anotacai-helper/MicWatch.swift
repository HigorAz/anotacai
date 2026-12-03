import CoreAudio
import Darwin
import Foundation

// `mic watch`: one JSON line each time some process other than Anotaçaí starts or stops taking audio input,
// `{"live":true}` or `{"live":false}`, and the state once at the start. It reads the audio process objects of
// macOS 14.2 (kAudioHardwarePropertyProcessObjectList, kAudioProcessPropertyIsRunningInput, kAudioProcessPropertyPID)
// once a second, so any microphone counts and output does not. Anotaçaí is the process that started the helper
// and everything below it (its audio service captures for it). It never opens a device. Ends when stdin closes,
// which is how the app says it is gone. Errors are a line `{"error":"<code>"}` and the watch goes on.

struct LiveOutput: Encodable {
  let live: Bool
}

struct InputUse {
  let pid: Int32
  let running: Bool
}

/// Whether a process that is not the app's, nor below it, runs audio input. `parents`: pid to parent pid.
func othersUseInput(_ uses: [InputUse], app: Int32, parents: [Int32: Int32]) -> Bool {
  func ours(_ pid: Int32) -> Bool {
    var p = pid
    for _ in 0..<64 {
      if p == app { return true }
      guard let up = parents[p], up > 1 else { return false }
      p = up
    }
    return false
  }
  return uses.contains { $0.running && !ours($0.pid) }
}

private func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(
    mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

private func processObjects() -> [AudioObjectID]? {
  var where_ = address(kAudioHardwarePropertyProcessObjectList)
  let system = AudioObjectID(kAudioObjectSystemObject)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(system, &where_, 0, nil, &size) == noErr else { return nil }
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(system, &where_, 0, nil, &size, &ids) == noErr else { return nil }
  return Array(ids.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
}

private func use(of process: AudioObjectID) -> InputUse? {
  var pid: pid_t = 0
  var size = UInt32(MemoryLayout<pid_t>.size)
  var where_ = address(kAudioProcessPropertyPID)
  guard AudioObjectGetPropertyData(process, &where_, 0, nil, &size, &pid) == noErr else { return nil }
  var running: UInt32 = 0
  size = UInt32(MemoryLayout<UInt32>.size)
  where_ = address(kAudioProcessPropertyIsRunningInput)
  guard AudioObjectGetPropertyData(process, &where_, 0, nil, &size, &running) == noErr else { return nil }
  return InputUse(pid: pid, running: running != 0)
}

private func parent(of pid: Int32) -> Int32? {
  var info = kinfo_proc()
  var size = MemoryLayout<kinfo_proc>.stride
  var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
  return info.kp_eproc.e_ppid
}

/// The parents of the processes and of theirs, as far as they go.
private func parents(of pids: [Int32]) -> [Int32: Int32] {
  var known: [Int32: Int32] = [:]
  for pid in pids {
    var p = pid
    for _ in 0..<64 {
      if known[p] != nil { break }
      guard let up = parent(of: p) else { break }
      known[p] = up
      if up <= 1 { break }
      p = up
    }
  }
  return known
}

/// Touched only on its queue.
private final class Watch: @unchecked Sendable {
  let queue = DispatchQueue(label: "anotacai.micwatch")
  let app = getppid()
  var last: Bool?
  var failed = false

  func look() {
    guard let objects = processObjects() else {
      if !failed { emit(ErrorOutput(error: "no-process-list")) }
      failed = true
      return
    }
    failed = false
    let uses = objects.compactMap(use(of:))
    let busy = uses.filter(\.running).map(\.pid)
    let live = othersUseInput(uses, app: app, parents: parents(of: busy))
    if live == last { return }
    last = live
    emit(LiveOutput(live: live))
  }
}

func micWatch() -> Never {
  let watch = Watch()
  let timer = DispatchSource.makeTimerSource(queue: watch.queue)
  timer.schedule(deadline: .now(), repeating: .seconds(1), leeway: .milliseconds(100))
  timer.setEventHandler { watch.look() }
  timer.resume()
  // The app closes stdin when it stops the watch or when it is gone.
  DispatchQueue.global().async {
    while FileHandle.standardInput.availableData.count > 0 {}
    exit(0)
  }
  dispatchMain()
}
