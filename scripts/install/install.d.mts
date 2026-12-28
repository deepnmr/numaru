export function activate(root: string, version: string, engineBin: string): Promise<void>;
export function engineForUpgrade(tarball: string, root: string, current: string): string | undefined;
export function installTarball(tarball: string, home: string, engineBin?: string): Promise<{ root: string; version: string }>;
