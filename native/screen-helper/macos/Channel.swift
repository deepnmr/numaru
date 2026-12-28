import CryptoKit
import Darwin
import Foundation

func executable(_ pid: pid_t) -> String? {
  var bytes = [UInt8](repeating: 0, count: 4096)
  guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0,
    let end = bytes.firstIndex(of: 0), end > 0,
    let path = String(bytes: bytes[..<end], encoding: .utf8)
  else { return nil }
  return URL(fileURLWithPath: path).resolvingSymlinksInPath().path
}

private func peer(_ fd: Int32) -> pid_t? {
  var pid: pid_t = 0
  var uid: uid_t = 0
  var group: gid_t = 0
  var length = socklen_t(MemoryLayout.size(ofValue: pid))
  guard getpeereid(fd, &uid, &group) == 0, uid == getuid(),
    getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &length) == 0,
    length == MemoryLayout<pid_t>.size, pid > 1
  else { return nil }
  return pid
}

func inspectPeer() -> Never {
  guard let pid = peer(3), let path = executable(pid), path == executable(getpid()) else { exit(1) }
  guard sameRunningCode(pid) else { exit(1) }
  print(pid)
  exit(0)
}

// Check the actual process, not only its path, against the inspector's own
// signed image. This detects mixed images, not replacement of both images.
private func sameRunningCode(_ pid: pid_t) -> Bool {
  func identity(_ process: pid_t) -> Data? {
    let flags = SecCSFlags()
    var guest: SecCode?
    var code: SecStaticCode?
    var info: CFDictionary?
    guard
      SecCodeCopyGuestWithAttributes(
        nil, [kSecGuestAttributePid: process] as CFDictionary, flags, &guest) == errSecSuccess,
      let guest, SecCodeCheckValidity(guest, flags, nil) == errSecSuccess,
      SecCodeCopyStaticCode(guest, flags, &code) == errSecSuccess, let code,
      SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
        == errSecSuccess,
      let details = info as? [String: Any],
      details[kSecCodeInfoIdentifier as String] as? String == "org.numaru.screen-helper"
    else { return nil }
    return details[kSecCodeInfoUnique as String] as? Data
  }
  guard let hash = identity(pid) else { return false }
  return identity(getpid()) == hash
}
private struct Credentials: Decodable {
  let pid: pid_t
  let path: String
  let secret: Data
}

private func credentials(_ folder: String) throws -> Credentials {
  let dir = open(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
  guard dir >= 0 else { throw Denial("Authentication") }
  defer { close(dir) }
  var st = stat()
  guard fstat(dir, &st) == 0, st.st_uid == getuid(), st.st_mode & 0o777 == 0o700 else {
    throw Denial("Authentication")
  }
  let fd = openat(dir, "auth", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
  guard fd >= 0 else { throw Denial("Authentication") }
  defer { close(fd) }
  guard fstat(fd, &st) == 0, st.st_uid == getuid(), st.st_nlink == 1,
    st.st_mode & S_IFMT == S_IFREG, st.st_mode & 0o777 == 0o600,
    st.st_size > 0, st.st_size <= 8192, unlinkat(dir, "auth", 0) == 0
  else { throw Denial("Authentication") }
  let bytes = try receive(fd, Int(st.st_size))
  let c = try JSONDecoder().decode(Credentials.self, from: bytes)
  guard c.secret.count == 32 else { throw Denial("Authentication") }
  return c
}

private func receive(_ fd: Int32, _ count: Int) throws -> Data {
  var data = Data(count: count)
  try data.withUnsafeMutableBytes { (p: UnsafeMutableRawBufferPointer) in
    var offset = 0
    while offset < count {
      let n = read(fd, p.baseAddress?.advanced(by: offset), count - offset)
      if n < 0 && errno == EINTR { continue }
      guard n > 0 else { throw Denial("Authentication") }
      offset += n
    }
  }
  return data
}

// The only action-capable invocation connects once. Neither stdin nor a second
// client can submit requests. Keep the startup deadline until the first hello.
func connectOwner(_ endpoint: String) throws -> pid_t {
  guard getppid() == 1,
    endpoint.range(of: "^/private/tmp/nmr-[a-f0-9]{32}/s$", options: .regularExpression) != nil
  else { throw Denial("Authentication") }
  let c = try credentials(String(endpoint.dropLast(2)))
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 3 else { throw Denial("Authentication") }
  defer { close(fd) }
  var address = sockaddr_un()
  let size = MemoryLayout<sockaddr_un>.size
  address.sun_len = UInt8(size)
  address.sun_family = sa_family_t(AF_UNIX)
  let path = endpoint.utf8CString
  guard path.count <= MemoryLayout.size(ofValue: address.sun_path) else {
    throw Denial("Authentication")
  }
  withUnsafeMutableBytes(of: &address.sun_path) { dest in
    path.withUnsafeBytes { dest.copyBytes(from: $0) }
  }
  let status = withUnsafePointer(to: &address) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      Darwin.connect(fd, $0, socklen_t(size))
    }
  }
  guard status == 0, let pid = peer(fd), pid == c.pid, let path = executable(pid), path == c.path,
    URL(fileURLWithPath: path).lastPathComponent == "node"
  else { throw Denial("Authentication") }
  let key = SymmetricKey(data: c.secret)
  var nonce = Data(count: 32)
  guard
    nonce.withUnsafeMutableBytes({ SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) })
      == errSecSuccess
  else { throw Denial("Authentication") }
  let output = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
  try output.write(contentsOf: nonce)
  let proof = try receive(fd, 32)
  guard
    HMAC<SHA256>.isValidAuthenticationCode(
      proof, authenticating: Data("client".utf8) + nonce, using: key)
  else { throw Denial("Authentication") }
  try output.write(
    contentsOf: Data(HMAC<SHA256>.authenticationCode(for: Data("helper".utf8) + nonce, using: key)))
  captureProof = CaptureProof(
    key: SymmetricKey(
      data: HMAC<SHA256>.authenticationCode(for: Data("capture-v1".utf8), using: key)))
  guard dup2(fd, STDIN_FILENO) == STDIN_FILENO, dup2(fd, STDOUT_FILENO) == STDOUT_FILENO else {
    throw Denial("Authentication")
  }
  return pid
}
