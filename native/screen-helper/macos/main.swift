import Darwin
import Foundation

let outputLock = NSLock()
let worker = DispatchQueue(label: "screen.action")
let admission = DispatchSemaphore(value: 1)
guard CommandLine.arguments.count == 2 else { exit(1) }
let endpoint = CommandLine.arguments[1]
if endpoint == "--peer-only" { inspectPeer() }
signal(SIGPIPE, SIG_IGN)
alarm(5)
guard let owner = try? connectOwner(endpoint) else { exit(1) }
let signals = [SIGTERM, SIGINT, SIGHUP].map { number -> DispatchSourceSignal in
  signal(number, SIG_IGN)
  let source = DispatchSource.makeSignalSource(
    signal: number, queue: .global(qos: .userInteractive))
  source.setEventHandler {
    control.release(stop: true)
    exit(1)
  }
  source.resume()
  return source
}
let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInteractive))
var sid = ""
var previous = 0
var session = Desktop()
func emit(_ r: Object, data: Object? = nil, error: Denial? = nil) {
  var response: Object = [
    "v": 1, "sid": text(r, "sid"), "id": r["id"] as? Int ?? 0, "ok": error == nil,
  ]
  if let error {
    var failure: Object = ["code": error.code, "reason": error.reason, "effect": error.effect]
    if text(r, "op") == "commit" && error.effect != "none" {
      failure["released"] = control.release()["released"]
    }
    response["error"] = failure
  } else {
    response["data"] = data
  }
  guard var bytes = try? JSONSerialization.data(withJSONObject: response), bytes.count <= 8_388_608
  else {
    if error == nil { emit(r, error: Denial("Protocol")) }
    return
  }
  bytes.append(10)
  outputLock.lock()
  defer { outputLock.unlock() }
  do { try FileHandle.standardOutput.write(contentsOf: bytes) } catch {
    control.release(stop: true)
    exit(1)
  }
}
func exact(_ o: Object, _ required: String, _ optional: String = "") throws {
  let keys = Set(o.keys)
  let need = Set(required.split(separator: " ").map(String.init))
  guard keys.isSuperset(of: need),
    keys.isSubset(of: need.union(optional.split(separator: " ").map(String.init)))
  else { throw Denial("Protocol") }
}
func unique(_ line: String) -> Bool {
  var stack: [Set<String>] = []
  var start: Int?
  var escaped = false
  let bytes = Array(line.utf8)
  for (i, ch) in bytes.enumerated() {
    if let begin = start {
      if escaped {
        escaped = false
        continue
      }
      if ch == 92 {
        escaped = true
        continue
      }
      if ch == 34 {
        start = nil
        let rest = bytes[(i + 1)...].drop(while: { [32, 9, 10, 13].contains($0) })
        if rest.first == 58 {
          guard !stack.isEmpty,
            let k = try? JSONDecoder().decode(String.self, from: Data(bytes[begin...i])),
            stack[stack.count - 1].insert(k).inserted
          else { return false }
        }
      }
    } else if ch == 34 {
      start = i
    } else if ch == 123 {
      stack.append([])
    } else if ch == 125 {
      _ = stack.popLast()
    }
  }
  return start == nil && stack.isEmpty
}
func process(_ line: String) {
  guard line.utf8.count <= 65536, unique(line),
    let r = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object
  else {
    emit([:], error: Denial("Protocol"))
    return
  }
  do {
    try exact(r, "v sid id ttlMs op args")
    let op = text(r, "op")
    let token = text(r, "sid")
    guard r["v"] as? Int == 1, !token.isEmpty, let id = r["id"] as? Int, id > previous,
      let ttl = r["ttlMs"] as? Int, (1...30000).contains(ttl), let a = r["args"] as? Object
    else { throw Denial("Protocol") }
    if op == "hello" {
      try exact(a, "clientBuild platform")
      guard sid.isEmpty, text(a, "platform") == "darwin" else { throw Denial("Protocol") }
      alarm(0)
      sid = token
      previous = id
      _ = control.pulse(first: true)
      timer.schedule(deadline: .now() + .milliseconds(50), repeating: .milliseconds(30))
      timer.setEventHandler {
        if kill(owner, 0) != 0 || control.expired() {
          control.release(stop: true)
          exit(1)
        }
      }
      timer.resume()
      emit(
        r,
        data: [
          "helperBuild": "swift-1", "platform": "darwin", "features": ["ax", "capture", "launch", "named-action", "click-buttons", "in-use"],
          "limits": ["lineBytes": 8_388_608, "nodes": 500, "textChars": 2048],
        ])
      return
    }
    guard token == sid else { throw Denial("Protocol") }
    previous = id
    switch op {
    case "pulse":
      try exact(a, "epoch")
      emit(r, data: ["epoch": a["epoch"] as? Int ?? 0, "stopReady": control.pulse()])
      return
    case "stop":
      try exact(a, "epoch reason")
      emit(r, data: control.release(stop: true))
      return
    case "close":
      try exact(a, "")
      let released = control.release(stop: true)
      emit(r, data: ["closed": true, "released": released["released"]!])
      return
    default: break
    }
    guard admission.wait(timeout: .now()) == .success else { throw Denial("Busy") }
    let until = now() + Double(ttl)
    worker.async {
      control.deadline = until
      do {
        let result = try session.perform(op, a)
        admission.signal()
        emit(r, data: result)
      } catch {
        admission.signal()
        emit(r, error: error as? Denial ?? Denial("Protocol"))
      }
    }
  } catch { emit(r, error: error as? Denial ?? Denial("Protocol")) }
}
DispatchQueue.global(qos: .userInteractive).async {
  var bytes = [UInt8]()
  var chunk = [UInt8](repeating: 0, count: 8192)
  while true {
    let n = read(STDIN_FILENO, &chunk, chunk.count)
    if n < 0 && errno == EINTR { continue }
    guard n > 0 else { break }
    for b in chunk.prefix(n) {
      if b == 10, let line = String(bytes: bytes, encoding: .utf8) {
        process(line)
        bytes.removeAll(keepingCapacity: true)
      } else if b == 10 || bytes.count >= 65536 {
        control.release(stop: true)
        exit(1)
      } else {
        bytes.append(b)
      }
    }
  }
  control.release(stop: true)
  exit(0)
}
dispatchMain()
