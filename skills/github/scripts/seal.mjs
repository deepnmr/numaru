// A sealed box (X25519, XSalsa20-Poly1305, BLAKE2b nonce), the form in which GitHub takes the value of a secret. Node has
// X25519 but neither Salsa20, Poly1305 nor a BLAKE2b with 24 bytes of output, so those are written out here.
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";

const rotl = (value, bits) => ((value << bits) | (value >>> (32 - bits))) >>> 0;
const words = (bytes, at, count) => Array.from({ length: count }, (_, index) => bytes.readUInt32LE(at + 4 * index));
// "expand 32-byte k"
const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

/** The twenty rounds over the state of key, constants and the 16 bytes `input`; `h` leaves out the final addition (HSalsa20). */
function salsa(key, input, h) {
	const k = words(key, 0, 8);
	const n = words(input, 0, 4);
	const start = [SIGMA[0], k[0], k[1], k[2], k[3], SIGMA[1], n[0], n[1], n[2], n[3], SIGMA[2], k[4], k[5], k[6], k[7], SIGMA[3]];
	const x = [...start];
	const quarter = (a, b, c, d) => {
		x[b] ^= rotl((x[a] + x[d]) >>> 0, 7);
		x[c] ^= rotl((x[b] + x[a]) >>> 0, 9);
		x[d] ^= rotl((x[c] + x[b]) >>> 0, 13);
		x[a] ^= rotl((x[d] + x[c]) >>> 0, 18);
	};
	for (let round = 0; round < 20; round += 2) {
		quarter(0, 4, 8, 12);
		quarter(5, 9, 13, 1);
		quarter(10, 14, 2, 6);
		quarter(15, 3, 7, 11);
		quarter(0, 1, 2, 3);
		quarter(5, 6, 7, 4);
		quarter(10, 11, 8, 9);
		quarter(15, 12, 13, 14);
	}
	const out = h ? [0, 5, 10, 15, 6, 7, 8, 9].map((index) => x[index]) : x.map((value, index) => (value + start[index]) >>> 0);
	const bytes = Buffer.alloc(out.length * 4);
	out.forEach((value, index) => bytes.writeUInt32LE(value >>> 0, 4 * index));
	return bytes;
}

export const hsalsa20 = (key, nonce16) => salsa(key, nonce16, true);

/** `length` bytes of the XSalsa20 stream for a 32-byte key and a 24-byte nonce. */
export function xsalsa20(key, nonce, length) {
	const subkey = hsalsa20(key, nonce.subarray(0, 16));
	const out = Buffer.alloc(length);
	const input = Buffer.alloc(16);
	nonce.copy(input, 0, 16, 24);
	for (let block = 0; 64 * block < length; block++) {
		input.writeBigUInt64LE(BigInt(block), 8);
		salsa(subkey, input, false).copy(out, 64 * block, 0, Math.min(64, length - 64 * block));
	}
	return out;
}

const le = (bytes) => bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
/** The one-time authenticator of `message` under a 32-byte key. */
export function poly1305(message, key) {
	const r = le(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
	const p = (1n << 130n) - 5n;
	let total = 0n;
	for (let at = 0; at < message.length; at += 16) {
		const block = message.subarray(at, at + 16);
		total = ((total + le(block) + (1n << BigInt(8 * block.length))) * r) % p;
	}
	total = (total + le(key.subarray(16, 32))) & ((1n << 128n) - 1n);
	const tag = Buffer.alloc(16);
	for (let index = 0; index < 16; index++) tag[index] = Number((total >> BigInt(8 * index)) & 0xffn);
	return tag;
}

/** XSalsa20-Poly1305: the tag, then the message under the stream. */
export function secretbox(message, nonce, key) {
	const stream = xsalsa20(key, nonce, 32 + message.length);
	const sealed = Buffer.from(message.map((byte, index) => byte ^ stream[32 + index]));
	return Buffer.concat([poly1305(sealed, stream.subarray(0, 32)), sealed]);
}

const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
/** The order of the message words in each round (RFC 7693, table SIGMA), one hexadecimal digit a word. */
const ORDER = [
	"0123456789abcdef",
	"ea489fd61c02b753",
	"b8c052fdae367194",
	"7931dcbe265a40f8",
	"905724afe1bc683d",
	"2c6a0b834d75fe19",
	"c51fed4a0763928b",
	"db7ec13950f4862a",
	"6fe9b308c2d714a5",
	"a2847615fb9e3cd0",
].map((row) => [...row].map((digit) => parseInt(digit, 16)));
const add = (a, b) => BigInt.asUintN(64, a + b);
const rotr = (value, bits) => BigInt.asUintN(64, (value >> BigInt(bits)) | (value << BigInt(64 - bits)));

/** BLAKE2b without a key, with `length` bytes of output (1 to 64). */
export function blake2b(message, length) {
	const h = [...IV];
	h[0] ^= 0x01010000n ^ BigInt(length);
	const compress = (block, counter, last) => {
		const m = Array.from({ length: 16 }, (_, index) => block.readBigUInt64LE(8 * index));
		const v = [...h, ...IV];
		v[12] ^= BigInt.asUintN(64, counter);
		v[13] ^= counter >> 64n;
		if (last) v[14] = BigInt.asUintN(64, ~v[14]);
		const mix = (a, b, c, d, x, y) => {
			v[a] = add(add(v[a], v[b]), x);
			v[d] = rotr(v[d] ^ v[a], 32);
			v[c] = add(v[c], v[d]);
			v[b] = rotr(v[b] ^ v[c], 24);
			v[a] = add(add(v[a], v[b]), y);
			v[d] = rotr(v[d] ^ v[a], 16);
			v[c] = add(v[c], v[d]);
			v[b] = rotr(v[b] ^ v[c], 63);
		};
		for (let round = 0; round < 12; round++) {
			const s = ORDER[round % 10];
			mix(0, 4, 8, 12, m[s[0]], m[s[1]]);
			mix(1, 5, 9, 13, m[s[2]], m[s[3]]);
			mix(2, 6, 10, 14, m[s[4]], m[s[5]]);
			mix(3, 7, 11, 15, m[s[6]], m[s[7]]);
			mix(0, 5, 10, 15, m[s[8]], m[s[9]]);
			mix(1, 6, 11, 12, m[s[10]], m[s[11]]);
			mix(2, 7, 8, 13, m[s[12]], m[s[13]]);
			mix(3, 4, 9, 14, m[s[14]], m[s[15]]);
		}
		for (let index = 0; index < 8; index++) h[index] ^= v[index] ^ v[index + 8];
	};
	let at = 0;
	for (; message.length - at > 128; at += 128) compress(message.subarray(at, at + 128), BigInt(at + 128), false);
	const rest = Buffer.alloc(128);
	message.copy(rest, 0, at);
	compress(rest, BigInt(message.length), true);
	const out = Buffer.alloc(64);
	h.forEach((value, index) => out.writeBigUInt64LE(value, 8 * index));
	return out.subarray(0, length);
}

const jwk = (bytes) => bytes.toString("base64url");
/** The key both sides of an X25519 exchange reach, as crypto_box_beforenm makes it. */
export function shared(publicKey, privateKey) {
	const secret = diffieHellman({ privateKey, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: jwk(publicKey) }, format: "jwk" }) });
	return hsalsa20(secret, Buffer.alloc(16));
}

/** crypto_box_seal: an envelope only the owner of the 32-byte X25519 `publicKey` can open. */
export function seal(message, publicKey) {
	if (publicKey.length !== 32) throw new Error("the public key of a sealed box has 32 bytes");
	const own = generateKeyPairSync("x25519");
	const mine = Buffer.from(own.publicKey.export({ format: "jwk" }).x, "base64url");
	const nonce = blake2b(Buffer.concat([mine, publicKey]), 24);
	return Buffer.concat([mine, secretbox(message, nonce, shared(publicKey, own.privateKey))]);
}

/** crypto_box_seal_open, for the tests: the X25519 key pair as raw bytes. */
export function open(sealed, publicKey, secretKey) {
	const theirs = sealed.subarray(0, 32);
	const nonce = blake2b(Buffer.concat([theirs, publicKey]), 24);
	const key = shared(theirs, createPrivateKey({ key: { kty: "OKP", crv: "X25519", d: jwk(secretKey), x: jwk(publicKey) }, format: "jwk" }));
	const box = sealed.subarray(32);
	const stream = xsalsa20(key, nonce, box.length + 16);
	if (!poly1305(box.subarray(16), stream.subarray(0, 32)).equals(box.subarray(0, 16))) return undefined;
	return Buffer.from(box.subarray(16).map((byte, index) => byte ^ stream[32 + index]));
}
