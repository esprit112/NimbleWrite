// The Linux copy's NVIDIA key: one line in a file only its owner can read (0600, in a 0700 folder), which is how Linux
// tools usually keep a personal token. The Windows app keeps its key itself (DPAPI) and never sets NIMBLEWRITE_KEY_FILE.
// Nothing here logs or returns the key.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The saved key, or '' when there is none or the file can't be read. */
export function readKeyFile(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Saves the key so only this user can read it, replacing any earlier one in a single step. */
export function writeKeyFile(file: string, key: string): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    // mode applies when the file is created; chmod again in case a stale temp file already existed.
    writeFileSync(tmp, `${key}\n`, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Removes the saved key. Returns false when there was none. */
export function removeKeyFile(file: string): boolean {
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}
