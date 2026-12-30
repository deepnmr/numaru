import AppKit
import Darwin
import Foundation
import SystemConfiguration

typealias Object = [String: Any]
struct Denial: Error {
  let code: String
  let effect: String
  let reason: String
  init(_ code: String, _ effect: String = "none", reason: String? = nil) {
    self.code = code
    self.effect = effect
    self.reason = reason ?? code
  }
}
func now() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }
func key() -> String { UUID().uuidString }
func text(_ record: Object, _ key: String) -> String { record[key] as? String ?? "" }
func rect(_ r: CGRect) -> Object { ["x": r.minX, "y": r.minY, "w": r.width, "h": r.height] }
func displays() -> [CGDirectDisplayID] {
  var ids = [CGDirectDisplayID](repeating: 0, count: 32)
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(32, &ids, &count) == .success else { return [] }
  return Array(ids.prefix(Int(count))).filter { CGDisplayIsAsleep($0) == 0 }
}
func holder() -> String {
  typealias Responsible = @convention(c) (pid_t) -> pid_t
  guard
    let pointer = dlsym(
      UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid")
  else { return "unknown" }
  let pid = unsafeBitCast(pointer, to: Responsible.self)(getpid())
  guard pid == getpid(), let path = executable(pid) else { return "unknown" }
  let url = URL(fileURLWithPath: path)
  if let app = NSRunningApplication(processIdentifier: pid),
    app.executableURL?.resolvingSymlinksInPath() == url, let name = app.localizedName
  {
    return name
  }
  return url.lastPathComponent
}
let responsible = holder()
func seat() -> String? {
  let env = ProcessInfo.processInfo.environment
  if ["SSH_TTY", "SSH_CLIENT", "SSH_CONNECTION"].contains(where: { env[$0] != nil }) {
    return "RemoteSession"
  }
  guard !displays().isEmpty, let s = CGSessionCopyCurrentDictionary() as? Object else {
    return "NoDisplay"
  }
  if s["CGSSessionScreenIsLocked"] as? Bool == true { return "Locked" }
  guard s["kCGSSessionOnConsoleKey"] as? Bool == true,
    s["kCGSSessionUserIDKey"] as? UInt32 == getuid()
  else { return "RemoteSession" }
  guard s["kCGSessionLoginDoneKey"] as? Bool == true,
    let console = SCDynamicStoreCopyConsoleUser(nil, nil, nil) as String?, console == NSUserName()
  else { return "LockUnknown" }
  return nil
}
func probe() -> Object {
  let reason = seat()
  var result: Object = [
    "holder": responsible, "stopReady": true, "display": !displays().isEmpty,
    "local": reason != "RemoteSession",
    "lock": reason == "Locked" ? "locked" : reason == nil ? "unlocked" : "unknown",
    "rights": [
      [
        "name": "accessibility", "setting": "Accessibility",
        "state": AXIsProcessTrusted() ? "granted" : "denied",
      ],
      [
        "name": "recording", "setting": "Screen & System Audio Recording (Screen Recording)",
        "state": CGPreflightScreenCaptureAccess() ? "granted" : "denied",
      ],
    ],
  ]
  if let reason { result["blockedReason"] = reason }
  return result
}

final class Control {
  private let mutex = NSLock()
  private var halted = false
  private var lastBeat = now()
  private var held: [CGKeyCode] = []
  private var button: CGPoint?
  private var mouse = CGMouseButton.left
  private var clicks: Int64 = 1
  private var verified = true
  private var limit = Double.infinity
  /// Whether this change has reached the app in any part. Only the worker uses it.
  var sent = false
  var deadline: Double {
    get {
      mutex.lock()
      defer { mutex.unlock() }
      return limit
    }
    set {
      mutex.lock()
      limit = newValue
      mutex.unlock()
    }
  }
  func pulse(first: Bool = false) -> Bool {
    mutex.lock()
    defer { mutex.unlock() }
    if !first && now() - lastBeat > 300 { halted = true }
    lastBeat = now()
    return !halted
  }
  func expired() -> Bool {
    mutex.lock()
    defer { mutex.unlock() }
    return now() - lastBeat > 300
  }
  func check() throws {
    if let reason = seat() { throw Denial(reason) }
    mutex.lock()
    defer { mutex.unlock() }
    guard !halted && now() < limit && now() - lastBeat <= 300 else { throw Denial("Stopped") }
  }
  func down(_ code: CGKeyCode, flags: CGEventFlags, stillFocused: () -> Bool) throws {
    try check()
    mutex.lock()
    defer { mutex.unlock() }
    guard !halted, !CGEventSource.keyState(.combinedSessionState, key: code),
      let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true)
    else { throw Denial("Busy") }
    guard stillFocused(), now() < limit, now() - lastBeat <= 300 else {
      throw Denial("FocusChanged", "partial")
    }
    held.append(code)
    event.flags = flags
    sent = true
    event.post(tap: .cghidEventTap)
  }
  func pointer(_ p: CGPoint, _ which: CGMouseButton = .left, clickState: Int64 = 1) throws {
    try check()
    mutex.lock()
    defer { mutex.unlock() }
    let down: CGEventType =
      which == .left ? .leftMouseDown : which == .right ? .rightMouseDown : .otherMouseDown
    guard !halted, button == nil || which == .left,
      button != nil || !CGEventSource.buttonState(.combinedSessionState, button: which),
      let event = CGEvent(
        mouseEventSource: nil, mouseType: button == nil ? down : .leftMouseDragged,
        mouseCursorPosition: p, mouseButton: which)
    else { throw Denial("Busy") }
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
    button = p
    mouse = which
    clicks = clickState
    sent = true
    event.post(tap: .cghidEventTap)
  }
  /// Lets the held button go between the two halves of a double click.
  func lift() throws {
    guard release()["released"] as? Bool == true else { throw Denial("ReleaseUnknown", "unknown") }
  }
  func post(_ event: CGEvent) throws {
    try check()
    mutex.lock()
    defer { mutex.unlock() }
    if halted { throw Denial("Stopped") }
    sent = true
    event.post(tap: .cghidEventTap)
  }
  func insert(_ string: String, stillFocused: () -> Bool) throws {
    for char in string {
      guard stillFocused(), AXIsProcessTrusted() else { throw Denial("FocusChanged", "partial") }
      try check()
      mutex.lock()
      defer { mutex.unlock() }
      let units = Array(String(char).utf16)
      guard !halted, let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
        let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false),
        !CGEventSource.keyState(.combinedSessionState, key: 0)
      else { throw Denial("Stopped") }
      down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      down.flags = []
      up.flags = []
      let modifiers: CGEventFlags = [
        .maskShift, .maskControl, .maskAlternate, .maskCommand, .maskSecondaryFn,
      ]
      guard stillFocused(), now() < limit, now() - lastBeat <= 300,
        CGEventSource.flagsState(.combinedSessionState).intersection(modifiers).isEmpty
      else { throw Denial("FocusChanged", "partial") }
      held.append(0)
      sent = true
      down.post(tap: .cghidEventTap)
      up.post(tap: .cghidEventTap)
      held.removeLast()
    }
  }
  @discardableResult func release(stop: Bool = false) -> Object {
    mutex.lock()
    defer { mutex.unlock() }
    if stop { halted = true }
    for code in held.reversed() {
      CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)?.post(tap: .cghidEventTap)
    }
    if let p = button {
      let up: CGEventType =
        mouse == .left ? .leftMouseUp : mouse == .right ? .rightMouseUp : .otherMouseUp
      let event = CGEvent(
        mouseEventSource: nil, mouseType: up, mouseCursorPosition: p, mouseButton: mouse)
      event?.setIntegerValueField(.mouseEventClickState, value: clicks)
      event?.post(tap: .cghidEventTap)
    }
    let limit = now() + 90
    while !held.isEmpty || button != nil {
      held = held.filter { CGEventSource.keyState(.combinedSessionState, key: $0) }
      if !CGEventSource.buttonState(.combinedSessionState, button: mouse) { button = nil }
      if now() >= limit { break }
      usleep(1000)
    }
    verified = verified && held.isEmpty && button == nil
    if !verified { halted = true }
    return [
      "stopped": halted, "released": verified, "remainingKeys": held.count,
      "remainingButtons": button == nil ? 0 : 1,
    ]
  }
}
let control = Control()
/// Runs one change. An error that says nothing arrived is corrected when something was already sent.
func accounted(_ change: () throws -> Object) throws -> Object {
  control.sent = false
  do { return try change() } catch {
    let failure = error as? Denial ?? Denial("Protocol")
    guard control.sent, failure.effect == "none" else { throw failure }
    throw Denial(
      failure.code, failure.code == "Stopped" ? "partial" : "unknown", reason: failure.reason)
  }
}
