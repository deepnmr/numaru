import AppKit
import Security

func get(_ e: AXUIElement, _ attr: String) -> CFTypeRef? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, attr as CFString, &v) == .success ? v : nil
}
func element(_ e: AXUIElement, _ attr: String) -> AXUIElement? {
  guard let v = get(e, attr), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
  return (v as! AXUIElement)
}
func bounds(_ e: AXUIElement) -> CGRect? {
  guard let pos = get(e, "AXPosition"), let size = get(e, "AXSize"),
    CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
  else { return nil }
  var p = CGPoint.zero
  var s = CGSize.zero
  guard AXValueGetValue(pos as! AXValue, .cgPoint, &p),
    AXValueGetValue(size as! AXValue, .cgSize, &s)
  else { return nil }
  guard p.x.isFinite, p.y.isFinite, s.width.isFinite, s.height.isFinite, s.width >= 0, s.height >= 0
  else { return nil }
  return CGRect(origin: p, size: s)
}
func label(_ e: AXUIElement) -> String {
  for attr in ["AXTitle", "AXDescription", "AXIdentifier"] {
    if let n = get(e, attr) as? String, !n.isEmpty { return String(n.prefix(512)) }
  }
  return ""
}
private let deniedBundles: Set<String> = [
  "dev.warp.warp-stable", "dev.warp.warp-preview", "co.zeit.hyper", "com.apple.scripteditor2",
  "com.apple.automator", "com.apple.keychainaccess", "com.apple.passwords", "com.bitwarden.desktop",
  "com.1password.1password", "com.agilebits.onepassword7", "com.mitchellh.ghostty",
  "net.kovidgoyal.kitty", "org.alacritty", "com.github.wez.wezterm", "org.kde.konsole",
  "com.apple.terminal", "com.googlecode.iterm2", "com.apple.shortcuts", "com.apple.securityagent",
  "com.apple.systempreferences", "cmd.exe", "powershell.exe", "pwsh.exe",
]
func safeApp(_ name: String, _ bundle: String) -> Bool {
  !deniedBundles.contains(bundle.lowercased()) && safe(name) && safe(bundle)
}
func safe(_ name: String) -> Bool {
  name.range(
    of:
      "(^|[.:_ -])(warp|hyper|cmd[.]exe|powershell|pwsh|konsole)([.:_ -]|$)|warp-stable|warp-preview|script.?editor|automator|keychain.?access|bitwarden|1password|onepassword|agilebits|keepass|strongbox|dashlane|lastpass|proton.?pass|키체인|terminal|iterm|console|ghostty|alacritty|wezterm|tabby|warp-terminal|kitty|xterm|hyperterm|developer tools|web inspector|run ?dialog|systempreferences|system settings|security|permission|privacy|password|securetext|개인정보|암호|비밀번호|터미널|보안|권한|실행 창",
    options: [.regularExpression, .caseInsensitive]) == nil
}
func safeAttributes(_ read: (String) -> (AXError, CFTypeRef?)) -> Bool {
  for attr in [
    "AXTitle", "AXDescription", "AXIdentifier", "AXSubrole", "AXRole", "AXProtectedContent",
  ] {
    let (status, raw) = read(attr)
    if status == .attributeUnsupported || status == .noValue { continue }
    guard status == .success, let raw else { return false }
    if attr == "AXProtectedContent" {
      guard raw as? Bool == false else { return false }
    } else {
      guard let string = raw as? String, safe(string) else { return false }
    }
  }
  return true
}
func allowed(_ e: AXUIElement) -> Bool {
  safeAttributes { attr in
    var v: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(e, attr as CFString, &v)
    return (status, v)
  }
}
// A conditional cast of a bridged array alone does not check the CF type of each member.
func elements(_ e: AXUIElement, _ attr: String) -> [AXUIElement] {
  guard let values = get(e, attr) as? [CFTypeRef],
    values.allSatisfy({ CFGetTypeID($0) == AXUIElementGetTypeID() })
  else { return [] }
  return values.map { $0 as! AXUIElement }
}
func children(_ e: AXUIElement) -> [AXUIElement] { elements(e, "AXChildren") }
func value(_ e: AXUIElement) -> String {
  guard allowed(e), let v = get(e, "AXValue") else { return "" }
  if let n = v as? NSNumber { return n.stringValue }
  return String((v as? String ?? "").prefix(1024))
}
func verified(_ app: NSRunningApplication) -> String? {
  guard let bundle = app.bundleIdentifier, let name = app.localizedName, safeApp(name, bundle)
  else {
    return nil
  }
  var code: SecCode?
  var info: CFDictionary?
  var staticCode: SecStaticCode?
  let flags = SecCSFlags()
  guard
    SecCodeCopyGuestWithAttributes(
      nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, flags, &code)
      == errSecSuccess, let code, SecCodeCheckValidity(code, flags, nil) == errSecSuccess,
    SecCodeCopyStaticCode(code, flags, &staticCode) == errSecSuccess, let staticCode,
    SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
      == errSecSuccess, let details = info as? [String: Any],
    details[kSecCodeInfoIdentifier as String] as? String == bundle
  else { return nil }
  var requirement: SecRequirement?
  if let team = details[kSecCodeInfoTeamIdentifier as String] as? String,
    SecRequirementCreateWithString("anchor apple generic" as CFString, flags, &requirement)
      == errSecSuccess,
    let requirement, SecCodeCheckValidity(code, flags, requirement) == errSecSuccess
  {
    return "mac:" + team + ":" + bundle
  }
  if SecRequirementCreateWithString("anchor apple" as CFString, flags, &requirement)
    == errSecSuccess, let requirement,
    SecCodeCheckValidity(code, flags, requirement) == errSecSuccess
  {
    return "mac:apple:" + bundle
  }
  // Locally built fixtures get a distinct identity for each signed binary, never an Apple identity.
  if bundle == "test.numaru.screen", let hash = details[kSecCodeInfoUnique as String] as? Data {
    return "mac:" + hash.map { String(format: "%02x", $0) }.joined() + ":" + bundle
  }
  return nil
}
struct Window {
  let launched: Date
  let owner: NSRunningApplication, app: String, ax: AXUIElement, root: AXUIElement, id: String
  var box: CGRect { bounds(root) ?? .zero }
  func live() -> Bool {
    !owner.isTerminated && owner.launchDate == launched && verified(owner) == app && allowed(root)
      && elements(ax, "AXWindows").contains(where: { CFEqual($0, root) })
  }
}
struct Snapshot {
  var gen = key(), refs: [String: AXUIElement] = [:], paths: [String: [String]] = [:]
}
struct Ticket {
  let intent: Object, element: AXUIElement, window: Window, name: String, role: String,
    expires: Double, consequence: Bool, oldValue: String?
}
func marker(_ root: AXUIElement) throws -> String {
  let deadline = now() + 500
  var queue = [root]
  var result = ""
  for i in 0..<500 {
    if i >= queue.count { break }
    try control.check()
    guard now() < deadline else { throw Denial("Timeout") }
    let e = queue[i]
    if allowed(e) {
      result += label(e) + ":" + value(e) + ":" + String(describing: bounds(e))
      if queue.count < 500 { queue += children(e).prefix(500 - queue.count) }
    }
  }
  return result
}
final class Desktop {
  var windows: [String: Window] = [:], snapshots: [String: Snapshot] = [:],
    tickets: [String: Ticket] = [:], frames: [String: Frame] = [:]
  func list(_ a: Object) throws -> Object {
    try exact(a, "kind", "app")
    for (id, w) in windows {
      try control.check()
      if w.owner.isTerminated || w.owner.launchDate != w.launched {
        windows[id] = nil
        snapshots[id] = nil
        frames[id] = nil
      }
    }
    let kind = text(a, "kind")
    var items: [Object] = []
    if kind == "displays" {
      for id in displays() {
        let r = CGDisplayBounds(id)
        guard !r.isEmpty, let mode = CGDisplayCopyDisplayMode(id), mode.pixelWidth > 0 else {
          throw Denial("NoDisplay")
        }
        items.append([
          "key": String(id), "name": "Display " + String(id), "bounds": rect(r),
          "scale": Double(mode.pixelWidth) / r.width,
        ])
      }
    } else {
      guard kind == "apps" || kind == "windows" else { throw Denial("Protocol") }
      if kind == "windows", a["app"] == nil {
        for w in windows.values {
          try control.check()
          guard w.live() else {
            windows[w.id] = nil
            snapshots[w.id] = nil
            frames[w.id] = nil
            continue
          }
          items.append(["key": w.id, "app": w.app, "name": label(w.root), "bounds": rect(w.box)])
        }
      } else {
        for owner in NSWorkspace.shared.runningApplications
        where owner.activationPolicy != .prohibited {
          try control.check()
          guard let app = verified(owner) else { continue }
          if kind == "apps" {
            if !items.contains(where: { text($0, "key") == app }) {
              items.append(["key": app, "name": owner.localizedName ?? app])
            }
            continue
          }
          guard app == text(a, "app") else { continue }
          let ax = AXUIElementCreateApplication(owner.processIdentifier)
          guard AXUIElementSetMessagingTimeout(ax, 0.15) == .success else { continue }
          for root in elements(ax, "AXWindows")
          where allowed(root) && bounds(root) != nil {
            let id =
              windows.values.first(where: {
                $0.owner == owner && CFEqual($0.root, root) && $0.live()
              })?.id ?? key()
            guard let launched = owner.launchDate, windows.count < 500 || windows[id] != nil else {
              continue
            }
            let w = Window(launched: launched, owner: owner, app: app, ax: ax, root: root, id: id)
            windows[id] = w
            items.append(["app": app, "name": label(root), "key": id, "bounds": rect(w.box)])
          }
        }
      }
    }
    return ["partial": items.count > 500, "items": Array(items.prefix(500))]
  }
  func snapshot(_ w: Window, menus: Bool, limit: Int) throws -> Object {
    var snap = Snapshot()
    // An element that is still there keeps its reference, so a later reading can be told as a difference.
    let before = snapshots[w.id]?.refs ?? [:]
    var earlier: [CFHashCode: [(String, AXUIElement)]] = [:]
    for (ref, e) in before { earlier[CFHash(e), default: []].append((ref, e)) }
    var rows: [Object] = []
    var focused: String?
    var cut = false
    let current = element(w.ax, "AXFocusedUIElement")
    guard let start = menus ? element(w.ax, "AXMenuBar") : w.root else {
      throw Denial("Unsupported")
    }
    var queue: [(AXUIElement, String?, [String])] = [(start, nil, [])]
    for i in 0..<limit {
      if i >= queue.count { break }
      try control.check()
      let (e, parent, path) = queue[i]
      guard allowed(e) else {
        cut = true
        continue
      }
      let name = label(e)
      let role = get(e, "AXRole") as? String ?? "unknown"
      let ref =
        earlier[CFHash(e)]?.first(where: { CFEqual($0.1, e) && snap.refs[$0.0] == nil })?.0 ?? key()
      let next = path + (!name.isEmpty && path.last != name ? [name] : [])
      let enabled = get(e, "AXEnabled") as? Bool != false
      if menus {
        if role == "AXMenuItem" {
          rows.append(["ref": ref, "path": next, "enabled": enabled])
          snap.paths[ref] = next
          snap.refs[ref] = e
        }
      } else {
        snap.refs[ref] = e
        var states = enabled ? ["enabled"] : []
        if let current, CFEqual(current, e) {
          focused = ref
          states.append("focused")
        }
        if get(e, "AXSelected") as? Bool == true { states.append("selected") }
        var actions: CFArray?
        if AXUIElementCopyActionNames(e, &actions) != .success { actions = nil }
        var row: Object = [
          "role": role, "name": name,
          "actions": Array(
            (actions as? [String] ?? []).filter {
              $0.utf16.count <= 64 && $0.rangeOfCharacter(from: .controlCharacters) == nil
            }.prefix(32)), "ref": ref,
          "states": states, "value": value(e),
        ]
        if let parent { row["parent"] = parent }
        if let r = bounds(e), !r.isEmpty { row["bounds"] = rect(r) }
        rows.append(row)
      }
      let kids = children(e)
      if queue.count + kids.count > limit { cut = true }
      queue += kids.prefix(limit - queue.count).map { ($0, ref, next) }
    }
    snapshots[w.id] = snap
    tickets.removeAll()
    if menus { return ["gen": snap.gen, "items": rows] }
    var data: Object = ["gen": snap.gen, "nodes": rows, "truncated": cut]
    if let focused { data["focused"] = focused }
    return data
  }
  func window(_ id: String) throws -> Window {
    guard let w = windows[id], w.live() else { throw Denial("StaleRef") }
    return w
  }
  func perform(_ op: String, _ a: Object) throws -> Object {
    if op == "probe" {
      try exact(a, "")
      return probe()
    }
    try control.check()
    guard responsible != "unknown" else { throw Denial("HolderUnknown") }
    if op == "capture" {
      guard CGPreflightScreenCaptureAccess() else { throw Denial("RecordingDenied") }
      do { return try withoutSecrets { try capture(a) } } catch {
        // A crop is cut from the kept picture, so a refused one must not stay.
        frames.removeAll()
        throw error
      }
    }
    if op == "list", text(a, "kind") == "displays" { return try list(a) }
    guard AXIsProcessTrusted() else { throw Denial("AccessibilityDenied") }
    switch op {
    case "list": return try list(a)
    case "tree", "menus":
      try exact(a, op == "tree" ? "win maxNodes" : "win")
      return try snapshot(
        window(text(a, "win")), menus: op == "menus",
        limit: min(500, max(1, a["maxNodes"] as? Int ?? 500)))
    case "locate":
      try exact(a, "win gen point")
      let win = text(a, "win")
      guard let snap = snapshots[win], snap.gen == text(a, "gen"), let point = a["point"] as? Object
      else { throw Denial("StaleRef") }
      let hit = try locate(point, window(win))
      guard let ref = snap.refs.first(where: { CFEqual($0.value, hit.1) })?.key else {
        throw Denial("StaleRef")
      }
      return ["ref": ref]
    case "inspect": return try inspect(a)
    case "commit": return try accounted { try commit(a) }
    case "find": return try find(a)
    case "launch": return try launch(a)
    default: throw Denial("Protocol")
    }
  }
}
