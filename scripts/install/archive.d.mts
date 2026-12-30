export function hash(data: Uint8Array): string;
export function shown(name: unknown): string;
/** Whether version a comes after version b, by the precedence of semver. */
export function newer(a: string, b: string): boolean;
export function tar(files: Iterable<readonly [string, Buffer]>): Buffer;
export function untar(bytes: Uint8Array): Map<string, Buffer>;
export interface ReleaseKey {
  name: string;
  /** The 32 bytes of the public key, in base64. */
  key: string;
}
export interface Manifest {
  version: string;
  engine: string;
  files: Record<string, { sha256: string; size: number }>;
  signature?: { key: string; value: string };
}
export function signedText(manifest: Manifest): Buffer;
export function signerOf(manifest: Manifest, keys?: readonly ReleaseKey[]): string | undefined;
export function requireSigned(bundle: { signedBy: string | undefined; version: string }, allowed: boolean): void;
export function verifyBundle(bytes: Uint8Array, keys?: readonly ReleaseKey[]): {
  version: string;
  manifest: Manifest;
  files: Map<string, Buffer>;
  signedBy: string | undefined;
};
