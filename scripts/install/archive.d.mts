export function hash(data: Uint8Array): string;
export function tar(files: Iterable<readonly [string, Buffer]>): Buffer;
export function untar(bytes: Uint8Array): Map<string, Buffer>;
export function verifyBundle(bytes: Uint8Array): {
  version: string;
  manifest: {
    version: string;
    engine: string;
    files: Record<string, { sha256: string; size: number }>;
  };
  files: Map<string, Buffer>;
};
