import Darwin
import Foundation

// Compile the shipped lease implementation, with a counter instead of an AX target.
struct Denial: Error {
  let code: String
  init(_ code: String) { self.code = code }
}
let lock = InputLock(directory: CommandLine.arguments[1])
var state = 0
func mutate() throws {
  try lock.withLease {
    do { try lock.withLease { fatalError("overlapping leases") } } catch let e as Denial {
      precondition(e.code == "Busy")
    }
    state += 1
  }
}
func mode() -> mode_t {
  var st = stat()
  precondition(lstat(lock.path, &st) == 0)
  return st.st_mode & 0o7777
}
do {
  try mutate()
  precondition(mode() == 0o600)
  try mutate()
  try mutate()
  precondition(chmod(lock.path, 0o110) == 0)
  try mutate()
  precondition(mode() == 0o600 && state == 4)
  let other = lock.path + ".other"
  precondition(link(lock.path, other) == 0)
  do {
    try mutate()
    fatalError("accepted hard link")
  } catch let e as Denial { precondition(e.code == "Busy") }
  precondition(unlink(lock.path) == 0 && symlink(other, lock.path) == 0)
  do {
    try mutate()
    fatalError("accepted symlink")
  } catch let e as Denial { precondition(e.code == "Busy") }
  print("mutations:", state)
} catch {
  perror("syscall")
  print("refused after", state, "mutations:", error)
  exit(1)
}
