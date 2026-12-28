import { expect, test } from "bun:test";
import { checkAddress } from "../../src/core/address.ts";

const denied = [
  "file:///etc/passwd",
  "ftp://example.com",
  "http://u:p@example.com",
  ...[
    "127.0.0.1",
    "127.255.1.2",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "192.0.2.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "2130706433",
    "0x7f.1",
    "017700000001",
    "127.1",
    "localhost",
    "x.localhost",
    "host.local",
    "host.internal",
  ].map((x) => `http://${x}/`),
  ...[
    "::1",
    "::",
    "fc00::1",
    "fdff::1",
    "fe80::1",
    "febf::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::127.0.0.1",
    "64:ff9b::a00:1",
    "2001:db8::1",
  ].map((x) => `http://[${x}]/`),
];
for (const url of denied)
  test(`refuses ${url}`, async () => {
    await expect(
      checkAddress(url, async () => [{ address: "93.184.216.34", family: 4 }]),
    ).rejects.toThrow();
  });
test("refuses a name if any DNS answer is private", async () => {
  await expect(
    checkAddress("https://example.com", async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]),
  ).rejects.toThrow("non-public");
});
test("refuses empty DNS answers", async () => {
  await expect(
    checkAddress("https://example.com", async () => []),
  ).rejects.toThrow();
});
test("allows public IPv4 and global IPv6 and returns the checked IP", async () => {
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"]) {
    const checked = await checkAddress(
      "https://example.com:8443/x",
      async () => [{ address, family: address.includes(":") ? 6 : 4 }],
    );
    expect(checked.address).toBe(address);
  }
});
test("refuses privileged non-web ports", async () => {
  await expect(
    checkAddress("https://example.com:22", async () => [
      { address: "8.8.8.8", family: 4 },
    ]),
  ).rejects.toThrow("port");
});
