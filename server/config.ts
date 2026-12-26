// Server configuration. Secrets never leave the server: in development they come from .env; the installed Windows
// app starts this server itself and passes the user's own NVIDIA key in its environment; the installed Linux copy
// keeps the key in a file of its own (NIMBLEWRITE_KEY_FILE), set from the editor's Settings.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { readKeyFile } from './keyFile';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** True for an installed copy (NIMBLEWRITE_PACKAGED=1): the Windows app or the Linux launcher started this server. */
const packaged = process.env.NIMBLEWRITE_PACKAGED === '1';
if (!packaged) loadEnv({ path: path.join(ROOT, '.env'), quiet: true });

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const dir = (v: string | undefined, fallback: string) => (v?.trim() ? path.resolve(v.trim()) : fallback);

export const config = {
  port: num(process.env.PORT, 4317),
  nim: {
    baseUrl: (process.env.NIM_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, ''),
    apiKey: (process.env.NVIDIA_API_KEY || '').trim(),
    checkModel: process.env.NIM_CHECK_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    writeModel: process.env.NIM_WRITE_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
    translateModel: process.env.NIM_TRANSLATE_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b',
    maxConcurrency: num(process.env.NIM_MAX_CONCURRENCY, 4),
  },
  braveKey: (process.env.BRAVE_API_KEY || '').trim(),
  /** Documents, settings and stats. The installed app keeps them in %APPDATA%\NimbleWrite\data. */
  dataDir: dir(process.env.NIMBLEWRITE_DATA_DIR, path.join(ROOT, 'data')),
  /** The built web editor, served on the API port. */
  distDir: dir(process.env.NIMBLEWRITE_WEB_DIR, path.join(ROOT, 'dist')),
  packaged,
  /**
   * Installed Linux copy: the NVIDIA key lives in this file and is added or changed in the editor's Settings. Empty
   * for the Windows app (its desktop companion keeps the key) and in development (.env).
   */
  keyFile: packaged ? dir(process.env.NIMBLEWRITE_KEY_FILE, '') : '',
  /** Exit after this many minutes with no requests (0 = never). The Linux launcher sets it; the editor sends a heartbeat. */
  idleExitMinutes: Math.max(0, Math.floor(num(process.env.NIMBLEWRITE_IDLE_EXIT_MINUTES, 0))),
  version: '1.2.2',
};

// The key passed in the environment wins (the Windows app does that); otherwise an installed Linux copy reads its file.
if (config.keyFile && !config.nim.apiKey) config.nim.apiKey = readKeyFile(config.keyFile);

/**
 * Where the user adds or changes their key: the Windows tray app, the editor's Settings (Linux), or .env (development).
 */
export const keySetup = (): 'desktop' | 'editor' | 'env' => (config.keyFile ? 'editor' : config.packaged ? 'desktop' : 'env');
