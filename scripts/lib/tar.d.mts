// Types for tar.mjs (used by tests/linux-package.test.ts).
export interface TarInput {
  path: string;
  mode: number;
  data?: Buffer;
  dir?: boolean;
}

export interface TarEntry {
  path: string;
  mode: number;
  type: 'file' | 'dir' | 'symlink' | 'other';
  linkname: string;
  data: Buffer;
}

export function createTarGz(entries: TarInput[], mtime: number): Buffer;
export function readTarGz(gz: Buffer): TarEntry[];
