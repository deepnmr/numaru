import Darwin
import Foundation

// A single advisory lease for every mutation in this login. Only descriptors
// referring to a private, regular, single-link file are eligible for repair.
struct InputLock {
  let path: String
  init() throws {
    var bytes = [CChar](repeating: 0, count: 4096)
    let n = confstr(_CS_DARWIN_USER_TEMP_DIR, &bytes, bytes.count)
    guard n > 1, n <= bytes.count, let directory = String(validatingCString: bytes) else {
      throw Denial("Busy")
    }
    var folder = stat()
    guard lstat(directory, &folder) == 0, folder.st_uid == getuid(),
      folder.st_mode & S_IFMT == S_IFDIR, folder.st_mode & 0o077 == 0
    else { throw Denial("Busy") }
    self.init(directory: directory)
  }
  init(directory: String) {
    path =
      URL(fileURLWithPath: directory).appendingPathComponent("numaru-screen-\(getuid()).lock").path
  }
  private func validate(_ fd: Int32) throws -> mode_t {
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_nlink == 1,
      info.st_mode & S_IFMT == S_IFREG
    else { throw Denial("Busy") }
    return info.st_mode & 0o7777
  }
  private func acquire() throws -> Int32 {
    let flags = O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK
    var fd = open(path, O_CREAT | flags | O_RDWR, 0o600)
    if fd < 0 && errno == EACCES {
      // Decimal 600 created mode 0110 (or 01130 before umask). An
      // unreadable file cannot be opened even with O_EVTONLY on macOS.
      var old = stat()
      guard lstat(path, &old) == 0, old.st_uid == getuid(), old.st_nlink == 1,
        old.st_mode & S_IFMT == S_IFREG, old.st_size == 0,
        [0o110, 0o100, 0o1110, 0o1100, 0o1130].contains(old.st_mode & 0o7777),
        fchmodat(AT_FDCWD, path, 0o600, AT_SYMLINK_NOFOLLOW) == 0
      else { throw Denial("Busy") }
      fd = open(path, flags | O_RDWR)
    }
    guard fd >= 0 else { throw Denial("Busy") }
    return fd
  }
  func withLease<T>(_ mutate: () throws -> T) throws -> T {
    let fd = try acquire()
    defer { close(fd) }
    guard try validate(fd) == 0o600, flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw Denial("Busy") }
    var held = stat()
    var named = stat()
    guard fstat(fd, &held) == 0, lstat(path, &named) == 0, held.st_nlink == 1, named.st_nlink == 1,
      held.st_dev == named.st_dev, held.st_ino == named.st_ino
    else { throw Denial("Busy") }
    return try mutate()
  }
}
