export function activate(root: string, version: string, engineBin: string): Promise<void>;
export { newer } from "./archive.mjs";
/** A bundle is its path or its bytes. */
export function engineForUpgrade(tarball: string | Buffer, root: string, current: string): string | undefined;
export function installTarball(
  tarball: string | Buffer,
  home: string,
  engineBin?: string,
  options?: { allowUnsigned?: boolean; forward?: boolean },
): Promise<{ root: string; version: string }>;
