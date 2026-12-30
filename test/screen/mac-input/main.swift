import AppKit

var failures = 0
func check(_ ok: Bool, _ what: String) {
  if !ok {
    print("FAILED", what)
    failures += 1
  }
}
func refusal(_ body: () throws -> Void) -> Denial? {
  do { try body() } catch { return error as? Denial }
  return nil
}

/// Numbers as the protocol hands them over.
func parsed(_ json: String) -> Object {
  try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! Object
}

// The wheel, given to a real scroll view whose window is never shown.
_ = NSApplication.shared
final class Page: NSView { override var isFlipped: Bool { true } }
func turned(_ dx: Int32, _ dy: Int32) -> CGPoint {
  let view = NSScrollView(frame: NSRect(x: 0, y: 0, width: 200, height: 200))
  view.hasVerticalScroller = true
  view.hasHorizontalScroller = true
  view.documentView = Page(frame: NSRect(x: 0, y: 0, width: 2000, height: 2000))
  let window = NSWindow(
    contentRect: view.frame, styleMask: [], backing: .buffered, defer: true)
  window.contentView = view
  view.contentView.scroll(to: NSPoint(x: 300, y: 300))
  let event = NSEvent(cgEvent: wheel(dx, dy, at: CGPoint(x: 7, y: 9))!)!
  view.scrollWheel(with: event)
  let end = Date().addingTimeInterval(1)
  while view.contentView.bounds.origin == CGPoint(x: 300, y: 300) && Date() < end {
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
  }
  let now = view.contentView.bounds.origin
  return CGPoint(x: now.x - 300, y: now.y - 300)
}
check(turned(0, 40) == CGPoint(x: 0, y: 40), "positive dy goes down: \(turned(0, 40))")
check(turned(0, -40) == CGPoint(x: 0, y: -40), "negative dy goes up: \(turned(0, -40))")
check(turned(40, 0) == CGPoint(x: 40, y: 0), "positive dx goes right: \(turned(40, 0))")
check(turned(-40, 0) == CGPoint(x: -40, y: 0), "negative dx goes left: \(turned(-40, 0))")
check(wheel(0, 1, at: CGPoint(x: 7, y: 9))?.location == CGPoint(x: 7, y: 9), "wheel position")
check(refusal { _ = try distance(parsed(#"{"dx": 0, "dy": 0}"#)) }?.code == "Unsupported", "no distance")
check(refusal { _ = try distance(parsed(#"{"dx": 0, "dy": 1001}"#)) }?.code == "Protocol", "too far")
check(refusal { _ = try distance(parsed(#"{"dx": 0.5, "dy": 1}"#)) }?.code == "Protocol", "part of a pixel")
check(refusal { _ = try distance(parsed(#"{"dx": -1000, "dy": 1000}"#)) } == nil, "the longest distance")

// What a failed input in front gives back, and what it says when that did not work.
func after(
  _ error: Error, ours: Bool = true, live: Bool = true, back: @escaping () throws -> Bool = { true }
) -> (Denial, Int) {
  var calls = 0
  let denial = undone(
    error, ours: { ours }, live: { live },
    giveBack: {
      calls += 1
      return try back()
    })
  return (denial, calls)
}
let stale = Denial("StaleFrame", "partial")
let (returned, once) = after(stale)
check(once == 1 && returned.reason == "StaleFrame", "a failed input gives the front back")
for (name, back) in [
  ("refused", { false }), ("failed", { throw Denial("NoDisplay") }),
] as [(String, () throws -> Bool)] {
  let (denial, calls) = after(stale, back: back)
  check(
    calls == 1 && denial.code == "StaleFrame" && denial.effect == "partial"
      && denial.reason.contains("RestoreFailed"), "a return that \(name) is said")
}
let (stop, stops) = after(Denial("Stopped"))
check(stops == 0 && stop.reason == "Stopped", "a stop leaves everything as it is")
check(after(stale, live: false).1 == 0, "nothing moves after a stop")
let (left, moves) = after(stale, ours: false)
check(moves == 0 && left.reason == "StaleFrame", "the app the person went to stays in front")

// An error after the first event or accessibility call no longer says that nothing arrived.
for (code, sent, effect) in [
  ("StaleFrame", false, "none"), ("StaleFrame", true, "unknown"), ("Stopped", true, "partial"),
] {
  let denial = refusal {
    _ = try accounted {
      if sent { control.sent = true }
      throw Denial(code)
    }
  }
  check(denial?.code == code && denial?.effect == effect, "\(code) sent=\(sent) is \(effect)")
}

// No picture while a password is typed. The real state of the system is only read, never set.
for states in [[true], [false, true], [false, false]] {
  var looks = 0
  var pictures = 0
  let denial = refusal {
    _ = try withoutSecrets(
      {
        looks += 1
        return states[looks - 1]
      }, { pictures += 1 })
  }
  check(
    denial?.code == (states.contains(true) ? "SecureInput" : nil) && looks == states.count
      && pictures == states.count - 1, "protected input \(states)")
}

// A picture that is too large as PNG is made smaller, one that fits is left alone.
func noise(_ width: Int, _ height: Int) -> CGImage {
  var bytes = [UInt8](repeating: 255, count: width * height * 4)
  var seed: UInt32 = 1
  for i in bytes.indices where i % 4 != 3 {
    seed = seed &* 1_664_525 &+ 1_013_904_223
    bytes[i] = UInt8(seed >> 24)
  }
  return CGImage(
    width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
    provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil, shouldInterpolate: false,
    intent: .defaultIntent)!
}
do {
  let small = try fitted(noise(400, 300))
  check(small.image.width == 400 && small.image.height == 300, "a picture that fits is kept")
  let (image, png) = try fitted(noise(2000, 1500))
  check(png.count <= 4_194_304, "a large picture fits: \(png.count)")
  let written = NSBitmapImageRep(data: png)
  check(
    written?.pixelsWide == image.width && written?.pixelsHigh == image.height,
    "the size reported is the size sent")
  check(
    image.width < 2000 && image.width >= 800 && abs(image.width * 3 - image.height * 4) < 4,
    "the shape stays: \(image.width)x\(image.height)")
} catch { check(false, "a large picture is refused: \(error)") }

if failures > 0 { exit(1) }
print("input assertions passed")
