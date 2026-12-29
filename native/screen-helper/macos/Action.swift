import AppKit
import Darwin

final class FocusWatch {
  let original = NSWorkspace.shared.frontmostApplication
  let cursor = CGEvent(source: nil)?.location
  let window: AXUIElement?, receiver: AXUIElement?
  private var changes = 0
  private let lock = NSLock()
  private var observers: [NSObjectProtocol] = []
  init() {
    let sys = AXUIElementCreateSystemWide()
    window = element(sys, "AXFocusedWindow")
    receiver = element(sys, "AXFocusedUIElement")
    let center = NSWorkspace.shared.notificationCenter
    observers.append(
      center.addObserver(
        forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil
      ) { [weak self] _ in self?.change() })
  }
  func change() {
    lock.lock()
    changes += 1
    lock.unlock()
  }
  func count() -> Int {
    let sys = AXUIElementCreateSystemWide()
    if original != NSWorkspace.shared.frontmostApplication
      || cursor != CGEvent(source: nil)?.location || window != element(sys, "AXFocusedWindow")
      || receiver != element(sys, "AXFocusedUIElement")
    {
      change()
    }
    lock.lock()
    defer { lock.unlock() }
    return changes
  }
  deinit {
    for observer in observers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
  }
}
func awaitState(_ limit: Double, _ predicate: () throws -> Bool) throws -> Bool {
  let end = now() + limit
  repeat {
    try control.check()
    if try predicate() {
      try control.check()
      return now() <= end
    }
    usleep(5000)
  } while now() < end
  return false
}
func current(_ w: Window) -> Bool {
  NSWorkspace.shared.frontmostApplication == w.owner && element(w.ax, "AXFocusedWindow") == w.root
}
// Element actions that only show, move or step a control; the TS side keeps the same list.
let plainActions: Set<String> = [
  "AXPress", "AXIncrement", "AXDecrement", "AXShowMenu", "AXScrollToVisible", "AXShowAlternateUI",
  "AXShowDefaultUI", "AXPick", "AXCancel", "AXRaise",
]
/// Whether the person is working in this app now: it is in front and had input in the last two seconds.
func inUse(_ w: Window) -> Bool {
  NSWorkspace.shared.frontmostApplication == w.owner
    && CGEventSource.secondsSinceLastEventType(
      .combinedSessionState, eventType: CGEventType(rawValue: ~0)!) < 2
}
func needsConfirmation(
  action: String, name: String, role: String, path: [String], text: String, previous: String?,
  named: String = ""
) -> Bool {
  if action == "action" && !plainActions.contains(named) { return true }
  let label = ([name, role, named] + path).joined(separator: " ").precomposedStringWithCompatibilityMapping
    .replacingOccurrences(of: "[\\s\\p{Cf}]", with: "", options: .regularExpression)
  let direct = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if action == "chord" || ["yes", "ok", "예", "네"].contains(direct) { return true }
  if ["press", "toggle", "menu", "click", "drag"].contains(action)
    && name.rangeOfCharacter(from: .alphanumerics) == nil
  {
    return true
  }
  if action == "set", let previous, !previous.isEmpty, previous != text { return true }
  if text.rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) != nil {
    return true
  }
  return label.range(
    of:
      "buy|purchase|sell|pay|transfer|send|submit|post|publish|delete|remove|erase|empty|trash|save|overwrite|allow|install|order|checkout|share|reply|confirm|authorize|approve|구매|구입|판매|지불|결제|송금|이체|전송|보내|게시|삭제|제거|지우|비우|저장|덮어쓰|확인|승인|설치|공유|허용|주문|답장",
    options: [.regularExpression, .caseInsensitive]) != nil
}
func pressKeys(_ keys: [String], stillFocused: () -> Bool) throws {
  let codes: [String: CGKeyCode] = [
    "command": 55, "control": 59, "shift": 56, "s": 1, "enter": 36, "return": 36, "backspace": 51,
    "left": 123, "right": 124, "up": 126, "down": 125, "tab": 48, "escape": 53, "space": 49,
  ]
  guard (1...2).contains(keys.count),
    keys.count == 1
      ? !["command", "control", "s"].contains(keys[0])
      : (keys[0] == "shift" && keys[1] != "command" && keys[1] != "control")
        || (["command", "control"].contains(keys[0]) && keys[1] == "s")
  else { throw Denial("PolicyBlocked") }
  var flags = CGEventFlags()
  for k in keys {
    guard let code = codes[k] else { throw Denial("PolicyBlocked") }
    if k == "shift" { flags.insert(.maskShift) }
    if k == "control" { flags.insert(.maskControl) }
    if k == "command" { flags.insert(.maskCommand) }
    try control.down(code, flags: flags, stillFocused: stillFocused)
  }
  _ = try awaitState(120) { false }
}
extension Desktop {
  func inspect(_ a: Object) throws -> Object {
    try exact(a, "intent")
    guard let i = a["intent"] as? Object, let p = i["params"] as? Object else {
      throw Denial("Protocol")
    }
    try exact(i, "action win gen ref route params")
    let w = try window(text(i, "win"))
    let action = text(i, "action")
    let route = text(i, "route")
    let ref = text(i, "ref")
    guard let s = snapshots[w.id], s.gen == text(i, "gen"), let e = s.refs[ref], allowed(e),
      get(e, "AXEnabled") as? Bool != false, let role = get(e, "AXRole") as? String
    else { throw Denial("StaleRef") }
    let params = [
      "press": "", "toggle": "", "raise": "", "focus": "", "set": "text", "type": "text",
      "chord": "keys", "menu": "path", "scroll": "dx dy", "click": "point", "drag": "from to",
      "action": "name",
    ]
    guard let fields = params[action], ["foreground", "background"].contains(route) else {
      throw Denial("Protocol")
    }
    try exact(p, fields, action == "scroll" ? "point" : action == "click" ? "count button" : "")
    if action == "click" {
      guard [nil, 1, 2].contains(p["count"] as? Int),
        p["count"] == nil || p["count"] is Int,
        [nil, "left", "middle", "right"].contains(p["button"] as? String),
        p["button"] == nil || p["button"] is String
      else { throw Denial("Protocol") }
    }
    if action == "menu" {
      guard let path = p["path"] as? [String], path == s.paths[ref],
        s.paths.values.filter({ $0 == path }).count == 1
      else { throw Denial("Ambiguous") }
    } else if !CFEqual(e, w.root) && element(e, "AXWindow") != w.root {
      throw Denial("StaleRef")
    }
    if route == "background" && !["press", "toggle", "menu", "set", "action"].contains(action) {
      throw Denial("BackgroundUnavailable")
    }
    if action == "set" || action == "type" {
      guard let value = p["text"] as? String, value.utf16.count <= 2048 else {
        throw Denial("Protocol")
      }
    }
    if action == "set" {
      var writable = DarwinBoolean(false)
      guard AXUIElementIsAttributeSettable(e, "AXValue" as CFString, &writable) == .success,
        writable.boolValue
      else { throw Denial("ReadOnly") }
    }
    if ["press", "toggle", "menu", "action"].contains(action) {
      var actions: CFArray?
      guard AXUIElementCopyActionNames(e, &actions) == .success,
        (actions as? [String] ?? []).contains(action == "action" ? text(p, "name") : "AXPress")
      else { throw Denial("Unsupported") }
    }
    for field in ["point", "from", "to"] where p[field] != nil {
      guard let point = p[field] as? Object else { throw Denial("StaleFrame") }
      let hit = try locate(point, w)
      guard CFEqual(hit.1, e) else { throw Denial("StaleFrame") }
    }
    let name = label(e)
    let previous = action == "set" ? get(e, "AXValue") as? String : nil
    if action == "set" && previous == nil { throw Denial("ReadOnly") }
    let consequence = needsConfirmation(
      action: action, name: name, role: role, path: s.paths[ref] ?? [], text: text(p, "text"),
      previous: previous, named: text(p, "name"))
    let ticket = key()
    tickets = [
      ticket: Ticket(
        intent: i, element: e, window: w, name: name, role: role, expires: now() + 30000,
        consequence: consequence, oldValue: previous)
    ]
    var result: Object = [
      "ticket": ticket, "app": w.app, "win": w.id, "role": role, "name": name,
      "risk": consequence ? ["consequence"] : [String](),
      "route": route, "proof": "changed", "expiresMs": 30000, "inUse": inUse(w),
    ]
    if action == "type" || action == "chord" {
      result["focused"] = element(w.ax, "AXFocusedUIElement") == e
    }
    if let path = s.paths[ref] { result["path"] = path }
    return result
  }
  func commit(_ a: Object) throws -> Object {
    try exact(a, "ticket permit")
    guard let t = tickets.removeValue(forKey: text(a, "ticket")), t.expires > now(),
      let p = t.intent["params"] as? Object
    else { throw Denial("StaleRef") }
    let route = text(t.intent, "route")
    let action = text(t.intent, "action")
    let w = t.window
    let e = t.element
    let front = route == "foreground"
    let approvals = try permit(a, front ? "front" : "")
    let again = try inspect(["intent": t.intent])
    tickets.removeAll()
    guard text(again, "name") == t.name, text(again, "role") == t.role, w.live() else {
      throw Denial("StaleRef")
    }
    if (t.consequence || (again["risk"] as? [String])?.isEmpty != true)
      && !approvals.contains("consequence")
    {
      throw Denial("ConsentRequired")
    }
    return try InputLock().withLease {
      let watch = FocusWatch()
      let before = try marker(w.root)
      let old = value(e)
      try control.check()
      guard t.expires > now(), w.live(), allowed(e), label(e) == t.name else {
        throw Denial("StaleRef")
      }
      let persist = action == "focus" || action == "raise"
      var restored = true
      var success = false
      do {
        if front && !current(w) {
          guard w.owner.activate(options: []),
            AXUIElementPerformAction(w.root, "AXRaise" as CFString) == .success,
            try awaitState(250, { current(w) })
          else { throw Denial("FocusFailed") }
        }
        try control.check()
        guard !front || current(w) else { throw Denial("FocusChanged") }
        guard AXIsProcessTrusted(), allowed(e), label(e) == t.name, w.live(), t.expires > now()
        else {
          throw Denial("StaleRef")
        }
        try control.check()
        defer {
          control.release()
          frames.removeAll()
        }
        switch action {
        case "press", "toggle", "menu", "action":
          let name = action == "action" ? text(p, "name") : "AXPress"
          guard AXUIElementPerformAction(e, name as CFString) == .success else {
            throw Denial("Unconfirmed", "unknown")
          }
        case "set":
          guard let previous = t.oldValue, previous == get(e, "AXValue") as? String else {
            throw Denial("StaleRef")
          }
          if previous != text(p, "text") {
            guard
              AXUIElementSetAttributeValue(e, "AXValue" as CFString, text(p, "text") as CFString)
                == .success
            else { throw Denial("Unconfirmed", "unknown") }
          }
        case "focus":
          guard AXUIElementSetAttributeValue(e, "AXFocused" as CFString, kCFBooleanTrue) == .success
          else { throw Denial("FocusFailed") }
        case "raise": break
        case "type", "chord":
          guard element(w.ax, "AXFocusedUIElement") == e, allowed(e) else {
            throw Denial("FocusFailed")
          }
          if action == "type" {
            try control.insert(text(p, "text")) {
              current(w) && element(w.ax, "AXFocusedUIElement") == e && allowed(e)
            }
          } else {
            try pressKeys(p["keys"] as? [String] ?? []) {
              current(w) && element(w.ax, "AXFocusedUIElement") == e && allowed(e)
            }
          }
        case "scroll":
          guard let dy = p["dy"] as? Int32, let dx = p["dx"] as? Int32, let r = bounds(e),
            let event = CGEvent(
              scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx,
              wheel3: 0)
          else { throw Denial("Unsupported") }
          event.location = CGPoint(x: r.midX, y: r.midY)
          try control.post(event)
        case "click", "drag":
          guard let point = p[action == "click" ? "point" : "from"] as? Object else {
            throw Denial("StaleFrame")
          }
          let start = try locate(point, w)
          guard CFEqual(start.1, e) else { throw Denial("StaleFrame") }
          if action == "drag" {
            guard let end = p["to"] as? Object, CFEqual(try locate(end, w).1, e) else {
              throw Denial("StaleFrame")
            }
          }
          let which: CGMouseButton =
            ["right": .right, "middle": .center][text(p, "button")] ?? .left
          let count = Int64(p["count"] as? Int ?? 1)
          if action == "click" && count == 2 {
            try control.pointer(start.0, which, clickState: 1)
            try control.lift()
            guard current(w), CFEqual(try locate(point, w).1, e) else {
              throw Denial("StaleFrame", "partial")
            }
          }
          try control.pointer(start.0, action == "click" ? which : .left, clickState: count)
          if action == "drag" {
            guard let end = p["to"] as? Object else { throw Denial("StaleFrame") }
            let target = try locate(end, w)
            guard CFEqual(target.1, e) else { throw Denial("StaleFrame", "partial") }
            let dest = target.0
            for step in 1...24 {
              let fraction = CGFloat(step) / 24
              guard current(w) else { throw Denial("FocusChanged", "partial") }
              try control.pointer(
                CGPoint(
                  x: start.0.x + (dest.x - start.0.x) * fraction,
                  y: start.0.y + (dest.y - start.0.y) * fraction))
              _ = try awaitState(10) { false }
            }
            guard current(w), allowed(e), label(e) == t.name, CFEqual(try locate(end, w).1, e)
            else { throw Denial("StaleFrame", "partial") }
          }
        default: throw Denial("Protocol")
        }
        guard control.release()["released"] as? Bool == true else {
          throw Denial("ReleaseUnknown", "unknown")
        }
        success = try awaitState(500) {
          switch action {
          case "raise": return current(w)
          case "focus": return element(w.ax, "AXFocusedUIElement") == e
          case "set": return value(e) == text(p, "text")
          case "toggle": return value(e) != old
          case "type": return value(e) != old && value(e).contains(text(p, "text"))
          default: return try marker(w.root) != before
          }
        }
      } catch {
        control.release()
        throw error
      }
      if front && !persist {
        if current(w), let original = watch.original {
          if let pt = watch.cursor, ["click", "drag"].contains(action) {
            restored = CGWarpMouseCursorPosition(pt) == .success
          }
          if original != w.owner { restored = original.activate(options: []) && restored }
          if let window = watch.window {
            restored =
              restored && AXUIElementPerformAction(window, "AXRaise" as CFString) == .success
          }
          if restored {
            restored = try awaitState(250) { NSWorkspace.shared.frontmostApplication == original }
          }
        } else {
          restored = false
        }
      }
      let count = watch.count()
      if !front && count != 0 { throw Denial("FocusChanged", "partial") }
      if !restored { throw Denial("RestoreFailed", "partial") }
      if !success { throw Denial("Unconfirmed", "unknown") }
      return [
        "observed": "changed", "focusChanges": count, "restored": restored, "route": route,
        "released": true,
      ]
    }
  }
}
