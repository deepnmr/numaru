import AppKit
import CryptoKit
import Foundation

let ids = [
  "dev.warp.Warp-Stable", "co.zeit.hyper", "com.apple.ScriptEditor2", "com.apple.keychainaccess",
  "com.bitwarden.desktop",
]
let missed = ids.filter { safe("Example" + $0) }
if !missed.isEmpty || !safe("Notescom.example.notes") {
  print("unexpected app policy", missed)
  exit(1)
}
precondition(ids.allSatisfy { !safeApp("Example", $0) })
precondition(
  !safeAttributes { ($0 == "AXDescription" ? .cannotComplete : .attributeUnsupported, nil) })
precondition(
  !safeAttributes { attr in
    (
      .success,
      (attr == "AXIdentifier" ? String(repeating: "x", count: 600) + "Password" : "Plain")
        as CFString
    )
  })
for (old, new, needed) in [
  ("", "ordinary", false), ("a", "a", false), ("a", "b", true), ("", "field\n", true),
] {
  precondition(
    needsConfirmation(
      action: "set", name: "Field", role: "AXTextField", path: [], text: new, previous: old)
      == needed)
}
for (name, needed) in [("Mark", false), ("Delete", true), ("Approve", true), ("확인", true)] {
  precondition(
    needsConfirmation(
      action: "click", name: name, role: "AXButton", path: [], text: "", previous: nil) == needed)
}
precondition(!unique("{\"a\":1,\"b\":\"́\",\"a\":2}"))
let request =
  try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! Object
var proof = CaptureProof(key: SymmetricKey(data: Data(repeating: 3, count: 32)))
let clock = Int(Date().timeIntervalSince1970 * 1000)
var altered = request
altered["target"] = ["kind": "window", "key": "other"]
precondition((try? proof.consume(altered, nowMs: clock)) == nil)
precondition((try? proof.consume(request, nowMs: clock + 30001)) == nil)
precondition((try? proof.consume(request, nowMs: clock)) != nil)
precondition((try? proof.consume(request, nowMs: clock)) == nil)
print("policy assertions passed")
