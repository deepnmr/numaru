import AppKit
import Darwin

/// The key and name of an app bundle on disk, from its signature, as `verified` gives them for a running app.
func verifiedBundle(_ url: URL) -> (key: String, name: String)? {
  guard let id = Bundle(url: url)?.bundleIdentifier else { return nil }
  let name = (FileManager.default.displayName(atPath: url.path) as NSString).deletingPathExtension
  guard safeApp(name, id) else { return nil }
  // The resources are checked when the app starts; reading every file of a large app here would take seconds.
  let flags = SecCSFlags(rawValue: kSecCSDoNotValidateResources)
  var code: SecStaticCode?
  var info: CFDictionary?
  guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
    SecStaticCodeCheckValidity(code, flags, nil) == errSecSuccess,
    SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
      == errSecSuccess, let details = info as? [String: Any],
    details[kSecCodeInfoIdentifier as String] as? String == id
  else { return nil }
  var requirement: SecRequirement?
  if let team = details[kSecCodeInfoTeamIdentifier as String] as? String,
    SecRequirementCreateWithString("anchor apple generic" as CFString, [], &requirement)
      == errSecSuccess, let requirement,
    SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
  {
    return ("mac:" + team + ":" + id, name)
  }
  if SecRequirementCreateWithString("anchor apple" as CFString, [], &requirement) == errSecSuccess,
    let requirement, SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
  {
    return ("mac:apple:" + id, name)
  }
  return nil
}
let appFolders = [
  "/Applications", "/Applications/Utilities", "/System/Applications",
  "/System/Applications/Utilities", NSHomeDirectory() + "/Applications",
]
extension Desktop {
  /// Installed apps whose name or app key is exactly this, any case.
  func find(_ a: Object) throws -> Object {
    try exact(a, "name")
    let wanted = text(a, "name").lowercased()
    var urls: [URL] = []
    for folder in appFolders {
      let names = (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []
      urls += names.filter { $0.hasSuffix(".app") }.map { URL(fileURLWithPath: folder + "/" + $0) }
    }
    if let id = wanted.split(separator: ":").last,
      let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: String(id))
    {
      urls.append(url)
    }
    var items: [Object] = []
    for url in urls where items.count < 50 {
      try control.check()
      let shown = (FileManager.default.displayName(atPath: url.path) as NSString)
        .deletingPathExtension.lowercased()
      guard let id = Bundle(url: url)?.bundleIdentifier?.lowercased(),
        shown == wanted || id == wanted || wanted.hasSuffix(":" + id),
        let found = verifiedBundle(url),
        shown == wanted || id == wanted || found.key.lowercased() == wanted,
        !items.contains(where: { text($0, "key") == found.key })
      else { continue }
      items.append(["key": found.key, "name": found.name])
    }
    return ["items": items]
  }
  /// Starts the app without bringing it forward. One the system first asks the person about is theirs to open.
  func launch(_ a: Object) throws -> Object {
    try exact(a, "app permit")
    _ = try permit(a, "launch")
    let app = text(a, "app")
    guard let id = app.split(separator: ":").last,
      let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: String(id)),
      verifiedBundle(url)?.key == app
    else { throw Denial("StaleRef") }
    if getxattr(url.path, "com.apple.quarantine", nil, 0, 0, 0) >= 0 {
      throw Denial("LaunchNeedsUser")
    }
    let watch = FocusWatch()
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.addsToRecentItems = false
    let done = DispatchSemaphore(value: 0)
    var started: NSRunningApplication?
    NSWorkspace.shared.openApplication(at: url, configuration: configuration) { running, _ in
      started = running
      done.signal()
    }
    guard done.wait(timeout: .now() + .seconds(20)) == .success, let started,
      verified(started) == app
    else { throw Denial("LaunchNeedsUser", "unknown") }
    if watch.count() != 0 { throw Denial("FocusChanged", "partial") }
    return ["launched": true]
  }
}
