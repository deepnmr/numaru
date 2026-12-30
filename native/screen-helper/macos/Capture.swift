import AppKit
import Carbon.HIToolbox
import CryptoKit
import ScreenCaptureKit

func geometry() -> String {
  displays().map {
    String($0) + String(describing: CGDisplayBounds($0))
      + String(CGDisplayCopyDisplayMode($0)?.pixelWidth ?? 0)
  }.joined()
}
struct Anchor {
  let element: AXUIElement, role: String, name: String, boundsAtCapture: CGRect
  init?(_ e: AXUIElement) {
    guard allowed(e), let r = get(e, "AXRole") as? String, let b = bounds(e) else { return nil }
    element = e
    role = r
    name = label(e)
    boundsAtCapture = b
  }
  func matches(_ e: AXUIElement) -> Bool {
    CFEqual(element, e) && allowed(e) && get(e, "AXRole") as? String == role && label(e) == name
      && bounds(e) == boundsAtCapture
  }
}
struct CaptureProof {
  let key: SymmetricKey
  private var used = Set<String>()
  init(key: SymmetricKey) { self.key = key }
  mutating func consume(_ a: Object, nowMs: Int) throws -> Int {
    guard let target = a["target"] as? Object, let p = a["permit"] as? Object,
      let auth = a["authorization"] as? Object,
      let expires = auth["expires"] as? Int, expires > nowMs, expires - nowMs <= 30000,
      let mac = Data(base64Encoded: text(auth, "mac")), let maxPx = a["maxPx"] as? Int
    else { throw Denial("ConsentRequired") }
    let call = text(p, "call")
    var crop = ""
    if let c = a["crop"] as? Object {
      crop = ["x", "y", "w", "h"].map { String(c[$0] as? Int ?? -1) }.joined(separator: ",")
    }
    let fields =
      [
        "capture", call, text(target, "kind"), text(target, "key"), String(expires), String(maxPx),
        crop,
      ] + (a["windows"] as? [String] ?? [])
    let message = fields.map { String($0.utf8.count) + ":" + $0 }.joined()
    guard !call.isEmpty, used.count < 4096,
      HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: Data(message.utf8), using: key),
      used.insert(call).inserted
    else { throw Denial("ConsentRequired") }
    return expires - nowMs
  }
}
var captureProof: CaptureProof?
struct Frame {
  let anchors: [Anchor], windows: [String]
  let id: String, box: CGRect, logical: CGRect, layout: String, at: Double, image: CGImage
}
func permit(_ a: Object, _ need: String) throws -> [String] {
  guard let p = a["permit"] as? Object else { throw Denial("ConsentRequired") }
  try exact(p, "call epoch approved deadlineMs")
  guard !text(p, "call").isEmpty, p["epoch"] as? Int == 1, let ttl = p["deadlineMs"] as? Int,
    (1...30000).contains(ttl), let list = p["approved"] as? [String],
    need.isEmpty || list.contains(need)
  else { throw Denial("ConsentRequired") }
  control.deadline = min(control.deadline, now() + Double(ttl))
  return list
}
let pictureLimit = 4_194_304
/// The picture as PNG, made smaller until it fits `limit`. Positions refer to the picture returned.
func fitted(_ picture: CGImage, limit: Int = pictureLimit) throws -> (image: CGImage, png: Data) {
  var image = picture
  while true {
    guard
      let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { throw Denial("CaptureUnavailable") }
    if png.count <= limit { return (image, png) }
    let width = image.width * 3 / 4
    let height = image.height * 3 / 4
    guard width > 0, height > 0,
      let canvas = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw Denial("CaptureUnavailable") }
    canvas.interpolationQuality = .high
    // Always from the first picture, so that it is blurred only once.
    canvas.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let smaller = canvas.makeImage() else { throw Denial("CaptureUnavailable") }
    image = smaller
  }
}
/// Takes a picture only while no app is reading a password, looked at before and after.
func withoutSecrets<T>(
  _ entering: () -> Bool = { IsSecureEventInputEnabled() }, _ take: () throws -> T
) throws -> T {
  let refused = Denial(
    "SecureInput",
    reason: "An app is taking protected keyboard input, such as a password. No picture is given.")
  if entering() { throw refused }
  let picture = try take()
  if entering() { throw refused }
  return picture
}
@available(macOS 14.0, *)
func grab(
  _ w: Window?, _ display: CGDirectDisplayID?, _ box: CGRect, _ maxPx: Int, _ approved: [Window]
) throws
  -> CGImage
{
  let done = DispatchSemaphore(value: 0)
  var image: CGImage?
  SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, _ in
    guard let content else {
      done.signal()
      return
    }
    let filter: SCContentFilter
    if let w {
      let candidates = content.windows.filter {
        $0.owningApplication?.processID == w.owner.processIdentifier && $0.frame == box
          && $0.windowLayer == 0
      }
      guard candidates.count == 1, let first = candidates.first, w.live(), w.box == box else {
        done.signal()
        return
      }
      filter = SCContentFilter(desktopIndependentWindow: first)
    } else if let d = content.displays.first(where: { $0.displayID == display }) {
      // Positive selection: do not capture unlisted, blocked or newly visible windows.
      var included: [SCWindow] = []
      for window in approved {
        let candidates = content.windows.filter {
          $0.owningApplication?.processID == window.owner.processIdentifier
            && $0.frame == window.box && $0.windowLayer == 0
        }
        guard candidates.count == 1, let only = candidates.first, window.live() else {
          done.signal()
          return
        }
        included.append(only)
      }
      guard !included.isEmpty else {
        done.signal()
        return
      }
      filter = SCContentFilter(display: d, including: included)
    } else {
      done.signal()
      return
    }
    let config = SCStreamConfiguration()
    let scale = min(CGFloat(maxPx) / max(box.width, box.height), CGFloat(filter.pointPixelScale))
    guard let width = Int(exactly: (box.width * scale).rounded()),
      let height = Int(exactly: (box.height * scale).rounded()),
      (1...maxPx).contains(width), (1...maxPx).contains(height)
    else {
      done.signal()
      return
    }
    config.width = width
    config.height = height
    config.showsCursor = false
    if #available(macOS 14.2, *) { config.ignoreShadowsSingleWindow = true }
    guard (try? control.check()) != nil, CGPreflightScreenCaptureAccess() else {
      done.signal()
      return
    }
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { result, _ in
      image = result
      done.signal()
    }
  }
  guard done.wait(timeout: .now() + 3) == .success, let image else {
    throw Denial("CaptureUnavailable")
  }
  return image
}
extension Desktop {
  func capture(_ a: Object) throws -> Object {
    try exact(a, "target maxPx permit authorization", "crop windows")
    _ = try permit(a, "capture")
    guard
      let remaining = try captureProof?.consume(a, nowMs: Int(Date().timeIntervalSince1970 * 1000))
    else { throw Denial("ConsentRequired") }
    control.deadline = min(control.deadline, now() + Double(remaining))
    guard #available(macOS 14.0, *), let t = a["target"] as? Object, let maxPx = a["maxPx"] as? Int,
      (1...4096).contains(maxPx)
    else { throw Denial("Unsupported") }
    try exact(t, "kind key")
    let id = text(t, "key")
    let kind = text(t, "kind")
    let w = kind == "window" ? try window(id) : nil
    let selected = a["windows"] as? [String] ?? []
    guard kind == "display" ? (1...100).contains(selected.count) : selected.isEmpty else {
      throw Denial("ConsentRequired")
    }
    let approved = try selected.map { try window($0) }
    var anchors = [Anchor]()
    if w != nil, let snapshot = snapshots[id] {
      for element in snapshot.refs.values {
        try control.check()
        if let anchor = Anchor(element) { anchors.append(anchor) }
      }
    }
    var recorded = now()
    let d = CGDirectDisplayID(id)
    let box: CGRect
    if let w {
      box = w.box
    } else if kind == "display", let d, displays().contains(d) {
      box = CGDisplayBounds(d)
    } else {
      throw Denial("StaleFrame")
    }
    guard !box.isEmpty, box.width.isFinite, box.height.isFinite else { throw Denial("StaleFrame") }
    let layout = geometry()
    var logical = box
    let taken: CGImage
    if let c = a["crop"] as? Object {
      try exact(c, "x y w h")
      guard let last = frames[id], last.box == box, last.layout == layout, last.windows == selected,
        now() - last.at < 5000,
        let x = c["x"] as? Int, let y = c["y"] as? Int, let width = c["w"] as? Int,
        let height = c["h"] as? Int, width > 0, height > 0, x >= 0, y >= 0
      else { throw Denial("StaleFrame") }
      let crop = CGRect(x: x, y: y, width: width, height: height)
      guard CGRect(x: 0, y: 0, width: last.image.width, height: last.image.height).contains(crop),
        let part = last.image.cropping(to: crop)
      else { throw Denial("StaleFrame") }
      let dx = last.logical.width / CGFloat(last.image.width)
      let dy = last.logical.height / CGFloat(last.image.height)
      logical = CGRect(
        x: last.logical.minX + crop.minX * dx, y: last.logical.minY + crop.minY * dy,
        width: crop.width * dx, height: crop.height * dy)
      taken = part
      anchors = last.anchors
      recorded = last.at
    } else {
      taken = try grab(w, d, box, maxPx, approved)
    }
    try control.check()
    let rep = NSBitmapImageRep(cgImage: taken)
    let (size, overflow) = rep.bytesPerRow.multipliedReportingOverflow(by: rep.pixelsHigh)
    guard !overflow, size > 0, layout == geometry(), w?.box ?? box == box,
      let pixels = rep.bitmapData,
      (0..<size).contains(where: { pixels[$0] != 0 })
    else { throw Denial("CaptureUnavailable") }
    let (image, bytes) = try fitted(taken)
    try control.check()
    let frame = Frame(
      anchors: anchors, windows: selected, id: key(), box: box, logical: logical, layout: layout,
      at: recorded, image: image)
    frames[id] = frame
    let region: Object = [
      "pixels": rect(CGRect(x: 0, y: 0, width: image.width, height: image.height)),
      "logical": rect(logical), "sx": CGFloat(image.width) / logical.width,
      "sy": CGFloat(image.height) / logical.height,
    ]
    return [
      "target": t, "frame": frame.id, "width": image.width, "height": image.height,
      "usable": !anchors.isEmpty, "regions": [region], "png64": bytes.base64EncodedString(),
    ]
  }
  func locate(_ p: Object, _ w: Window) throws -> (CGPoint, AXUIElement) {
    try exact(p, "frame x y")
    guard let f = frames[w.id], f.id == text(p, "frame"), f.box == w.box, f.layout == geometry(),
      now() - f.at < 5000, let x = p["x"] as? Int, let y = p["y"] as? Int,
      (0..<f.image.width).contains(x), (0..<f.image.height).contains(y)
    else { throw Denial("StaleFrame") }
    let loc = CGPoint(
      x: f.logical.minX + CGFloat(x) * f.logical.width / CGFloat(f.image.width),
      y: f.logical.minY + CGFloat(y) * f.logical.height / CGFloat(f.image.height))
    var hit: AXUIElement?
    guard w.box.contains(loc),
      AXUIElementCopyElementAtPosition(w.ax, Float(loc.x), Float(loc.y), &hit) == .success, let hit,
      f.anchors.contains(where: { $0.matches(hit) }), let owner = element(hit, "AXWindow"),
      CFEqual(owner, w.root)
    else { throw Denial("StaleFrame") }
    return (loc, hit)
  }
}
