import AppKit
import Foundation

func emit(_ s: String) { FileHandle.standardOutput.write(Data((s + "\n").utf8)) }
func appList(_ id: String) -> [NSRunningApplication] {
  NSRunningApplication.runningApplications(withBundleIdentifier: id)
}
let id = "com.apple.calculator"
let workspace = NSWorkspace.shared
let mode = CommandLine.arguments[1]
// The launchd job owns the private line protocol. Launch Services doesn't inherit
// its descriptors, so accept a single connection from the exact app it returns.
if mode == "fixture" {
  let bundle = URL(fileURLWithPath: CommandLine.arguments[2]).resolvingSymlinksInPath()
  let fixtureID = "test.numaru.screen"
  guard bundle.lastPathComponent == "Fixture.app", Bundle(url: bundle)?.bundleIdentifier == fixtureID,
    appList(fixtureID).isEmpty
  else {
    emit("fixture unavailable")
    exit(1)
  }
  // cwd is the GUI job's fresh 0700 directory. Keep the socket name short.
  let path = FileManager.default.currentDirectoryPath + "/app.sock"
  let listener = socket(AF_UNIX, SOCK_STREAM, 0)
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  guard path.utf8CString.count <= MemoryLayout.size(ofValue: address.sun_path) else { exit(1) }
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
  let bound = withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      Darwin.bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard bound == 0, chmod(path, 0o600) == 0, listen(listener, 1) == 0 else { exit(1) }
  let config = NSWorkspace.OpenConfiguration()
  config.activates = false
  config.createsNewApplicationInstance = true
  config.addsToRecentItems = false
  config.promptsUserIfNeeded = false
  config.environment = ["NUMARU_FIXTURE_SOCKET": path]
  workspace.openApplication(at: bundle, configuration: config) { app, error in
    guard let app, app.bundleIdentifier == fixtureID,
      app.bundleURL?.resolvingSymlinksInPath().path == bundle.path,
      app.launchDate != nil, appList(fixtureID) == [app], !app.isActive
    else {
      emit("fixture launch failed: \(error?.localizedDescription ?? "unexpected identity or state")")
      exit(1)
    }
    let pid = app.processIdentifier
    DispatchQueue.global().async {
      let fd = accept(listener, nil, nil)
      close(listener)
      unlink(path)
      var peer: pid_t = 0
      var size = socklen_t(MemoryLayout<pid_t>.size)
      guard fd >= 0, getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &size) == 0,
        peer == pid, pid > 1
      else { exit(1) }
      emit("fixture pid=\(pid) bundle=\(fixtureID)")
      let channel = FileHandle(fileDescriptor: fd)
      DispatchQueue.global().async {
        while let line = readLine() { channel.write(Data((line + "\n").utf8)) }
        shutdown(fd, SHUT_WR)
      }
      while true {
        let data = channel.availableData
        if data.isEmpty { break }
        FileHandle.standardOutput.write(data)
      }
      exit(0)
    }
  }
  RunLoop.main.run()
  exit(1)
}
if mode == "state" {
  let keys = [36, 56, 55, 59].filter {
    CGEventSource.keyState(.combinedSessionState, key: CGKeyCode($0))
  }
  emit(
    String(keys.count) + " "
      + String(CGEventSource.buttonState(.combinedSessionState, button: .left)))
  exit(0)
}
if mode == "pixels" {
  guard let image = NSBitmapImageRep(data: FileHandle.standardInput.readDataToEndOfFile()) else {
    emit("unreadable")
    exit(1)
  }
  for x in stride(from: 0, to: image.pixelsWide, by: 2) {
    for y in stride(from: 0, to: image.pixelsHigh, by: 2) {
      if let c = image.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB), c.redComponent > 0.95,
        c.greenComponent < 0.05, c.blueComponent > 0.95
      {
        emit("marker")
        exit(1)
      }
    }
  }
  emit("clean")
  exit(0)
}
if mode == "locked" || mode == "unlocked" {
  let name = Notification.Name("com.apple.screenIs" + (mode == "locked" ? "Locked" : "Unlocked"))
  _ = DistributedNotificationCenter.default().addObserver(
    forName: name, object: nil, queue: .main
  ) { _ in
    emit(mode)
    exit(0)
  }
  emit("ready")
  RunLoop.main.run()
}
guard mode == "calculator", appList(id).isEmpty else {
  emit("occupied")
  exit(77)
}
let started = Date()
let config = NSWorkspace.OpenConfiguration()
config.activates = false
config.createsNewApplicationInstance = true
config.addsToRecentItems = false
var created: NSRunningApplication?
var transitions = 0
var result: Int32?
// A stopped test (the job is booted out) must not leave the Calculator instance it started.
signal(SIGTERM, SIG_IGN)
let stopSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
stopSource.setEventHandler {
  result = 1
  if created?.terminate() != true { exit(1) }
}
stopSource.resume()
let observer = workspace.notificationCenter.addObserver(
  forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { _ in transitions += 1 }
workspace.openApplication(
  at: URL(fileURLWithPath: "/System/Applications/Calculator.app"), configuration: config
) { app, _ in
  guard let app, app.bundleIdentifier == id, let date = app.launchDate, date >= started,
    appList(id).count == 1
  else {
    emit("occupied")
    exit(77)
  }
  created = app
  emit("ready")
  DispatchQueue.global().async {
    _ = readLine()
    DispatchQueue.main.async {
      guard let app = created else { exit(1) }
      emit("changes " + String(transitions))
      if !app.terminate() { exit(1) }
    }
  }
}
let ended = workspace.notificationCenter.addObserver(
  forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main
) { note in
  if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
    app == created
  {
    let code = result ?? (transitions == 0 ? 0 : 1)
    emit("bye " + String(code))
    exit(code)
  }
}
RunLoop.main.run()
