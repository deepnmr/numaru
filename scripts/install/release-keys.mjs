// The public Ed25519 keys whose signature makes a bundle one of numaru's own. The first signs releases; the second is kept
// apart from it and signs only when the first is lost or has leaked, so that installed versions still take the next one.
export const releaseKeys = [
  { name: "release-2026", key: "uT/vKR1SNld0/gf0Z/rCj066Yf2qXdpSYgZ+eBgsed8=" },
  { name: "recovery-2026", key: "qBZFulZYUyXLTYCa420NOzQVME37QlEkF1co7ZpeHJg=" },
];
