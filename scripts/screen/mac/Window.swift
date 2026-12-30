import AppKit

// Connect before creating any windows. The observer checks our kernel peer PID.
func connectObserver() {
  guard let path = ProcessInfo.processInfo.environment["NUMARU_FIXTURE_SOCKET"] else { exit(1) }
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  guard path.utf8CString.count <= MemoryLayout.size(ofValue: address.sun_path) else { exit(1) }
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
  let status = withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  guard status == 0, dup2(fd, STDIN_FILENO) >= 0, dup2(fd, STDOUT_FILENO) >= 0 else { exit(1) }
  close(fd)
}

func send(_ line: String) { FileHandle.standardOutput.write(Data((line + "\n").utf8)) }
final class Board: NSView {
  let status = NSTextField(labelWithString: "Idle")
  override func scrollWheel(with event: NSEvent) {
    // The system's own signs: a view moves down for a negative y and right for a negative x.
    let turn = [event.scrollingDeltaX, event.scrollingDeltaY].map { String(Int($0)) }
    let spot = convert(event.locationInWindow, from: nil)
    status.stringValue = "Scrolled " + turn.joined(separator: " ")
    send("scrolled " + (turn + [spot.x, spot.y].map { String(Int($0)) }).joined(separator: " "))
  }
  override func mouseDown(with event: NSEvent) { send("down") }
  override func mouseDragged(with event: NSEvent) { status.stringValue = "Dragging" }
  override func mouseUp(with event: NSEvent) {
    status.stringValue = "Dropped"
    send("drop " + String(Int(event.locationInWindow.x)))
  }
  override func keyDown(with event: NSEvent) { send("key") }
}
final class Fixture: NSObject, NSApplicationDelegate {
  let board = Board(frame: NSRect(x: 0, y: 0, width: 460, height: 360)),
    field = NSTextField(string: ""), remove = NSButton(),
    main = NSWindow(
      contentRect: NSRect(x: 90, y: 120, width: 460, height: 360), styleMask: [.titled],
      backing: .buffered, defer: false),
    second = NSWindow(
      contentRect: NSRect(x: 650, y: 140, width: 180, height: 120), styleMask: [.titled],
      backing: .buffered, defer: false)
  var count = 0
  @objc func mark(_ sender: Any) {
    count += 1
    board.status.stringValue = "Marked " + String(count)
    board.status.setAccessibilityLabel(board.status.stringValue)
    send("marked " + String(count))
  }
  @objc func ignore(_ sender: Any) {}
  func applicationDidFinishLaunching(_ notification: Notification) {
    main.title = "Target"
    second.title = "Occluder"
    second.backgroundColor = .magenta
    main.contentView = board
    board.setAccessibilityElement(true)
    board.setAccessibilityRole(.group)
    board.setAccessibilityLabel("Board")
    field.setAccessibilityLabel("Entry")
    field.frame = NSRect(x: 20, y: 180, width: 300, height: 40)
    board.addSubview(field)
    for (i, b) in [NSButton(), remove, NSButton()].enumerated() {
      b.title = ["Mark", "Delete", "Silent"][i]
      b.frame = NSRect(x: 10 + i * 140, y: 250, width: 120, height: 40)
      b.target = self
      b.action = i == 2 ? #selector(ignore) : #selector(mark)
      board.addSubview(b)
    }
    board.status.frame = NSRect(x: 20, y: 130, width: 200, height: 30)
    board.addSubview(board.status)
    board.status.setAccessibilityLabel("Idle")
    let menu = NSMenu()
    let item = menu.addItem(withTitle: "Fixture", action: nil, keyEquivalent: "")
    let sub = NSMenu(title: "Fixture")
    for title in ["Mark via menu", "Duplicate", "Duplicate"] {
      let entry = sub.addItem(withTitle: title, action: #selector(mark), keyEquivalent: "")
      entry.target = self
    }
    item.submenu = sub
    NSApp.mainMenu = menu
    main.initialFirstResponder = field
    // Sets the first responder inside the window; it does not activate the app or make the window key.
    main.makeFirstResponder(field)
    main.orderBack(nil)
    second.orderBack(nil)
    send("fixture: launchDate=\(NSRunningApplication.current.launchDate != nil) visible=\([main, second].filter { $0.isVisible }.count)")
    send("ready")
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      send("key")
      return event
    }
    DispatchQueue.global().async {
      while let line = readLine() { DispatchQueue.main.async { self.handle(line) } }
      send("bye")
      exit(0)
    }
  }
  func handle(_ line: String) {
    switch line {
    case "replace": remove.title = "Replaced"
    case "move": main.setFrameOrigin(NSPoint(x: 110, y: 140))
    case "other":
      if NSScreen.screens.count > 1 {
        let r = NSScreen.screens[1].visibleFrame
        main.setFrameOrigin(NSPoint(x: r.minX + 20, y: r.minY + 20))
      }
    case "cover":
      second.setFrameOrigin(main.frame.origin)
      second.order(.above, relativeTo: main.windowNumber)
    case "state":
      send("state " + String(count) + " " + field.stringValue)
      return
    default: break
    }
    send("ok")
  }
}
connectObserver()
let app = NSApplication.shared
let delegate = Fixture()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
