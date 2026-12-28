import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type Resolver = (
  host: string,
) => Promise<readonly { address: string; family: number }[]>;
export const resolveAddresses: Resolver = (host) => lookup(host, { all: true });

function ipv4Public(address: string): boolean {
  const p = address.split(".").map(Number);
  const [a = 0, b = 0, c = 0] = p;
  return !(
    address === "168.63.129.16" ||
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 &&
      (b === 168 ||
        b === 0 ||
        (b === 88 && c === 99) ||
        (b === 0 && c === 2))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Shared by browser navigation and web requests. */
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return ipv4Public(address);
  if (isIP(address) !== 6) return false;
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const halves = normalized.split("::");
  const left = (halves[0] ?? "").split(":").filter(Boolean);
  const right = (halves[1] ?? "").split(":").filter(Boolean);
  const words =
    halves.length === 2
      ? [
          ...left,
          ...Array<string>(8 - left.length - right.length).fill("0"),
          ...right,
        ]
      : left;
  const n = words.map((x) => Number.parseInt(x, 16));
  // Embedded IPv4 forms are checked as IPv4, including NAT64's well-known prefix.
  if (
    (n.slice(0, 5).every((x) => x === 0) && (n[5] === 0 || n[5] === 65535)) ||
    (n[0] === 0x64 && n[1] === 0xff9b && n.slice(2, 6).every((x) => x === 0))
  ) {
    const hi = n[6] ?? 0,
      lo = n[7] ?? 0;
    return ipv4Public(`${hi >>> 8}.${hi & 255}.${lo >>> 8}.${lo & 255}`);
  }
  // Only global unicast; exclude documentation, protocol assignments, transition and reserved space.
  return (
    (n[0] ?? 0) >= 0x2000 &&
    (n[0] ?? 0) <= 0x3fff &&
    !(n[0] === 0x2001 && ((n[1] ?? 0) < 0x200 || n[1] === 0xdb8)) &&
    n[0] !== 0x2002 &&
    !(n[0] === 0x3fff && (n[1] ?? 0) < 0x1000)
  );
}

export async function checkAddress(
  input: string,
  resolver: Resolver = resolveAddresses,
  allowTestAddress?: (ip: string) => boolean,
) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("refused: only http and https URLs are allowed");
  if (url.username || url.password) throw new Error("refused: URL credentials");
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host))
    throw new Error("refused: non-public hostname");
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (port !== 80 && port !== 443 && port < 1024)
    throw new Error("refused: port must be 80, 443, or at least 1024");
  const answers = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolver(host);
  if (
    !answers.length ||
    answers.some(
      (x) => !publicAddress(x.address) && !allowTestAddress?.(x.address),
    )
  )
    throw new Error("refused: non-public address");
  const chosen = answers[0];
  if (!chosen) throw new Error("refused: no DNS address");
  return { url, address: chosen.address, family: chosen.family };
}
