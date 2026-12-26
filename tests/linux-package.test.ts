// The installed Linux copy: its NVIDIA key lives in a file only the user can read and is set from the editor's
// Settings; its server can stop after a quiet spell; and the package is a tarball with exact Unix modes. The key
// routes run against a fake NVIDIA endpoint, in empty temporary folders (never the real ones), and never read .env.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { createTarGz, readTarGz } from '../scripts/lib/tar.mjs';
import { readKeyFile, removeKeyFile, writeKeyFile } from '../server/keyFile';

const posix = process.platform !== 'win32';
const ROOT = path.resolve(import.meta.dirname, '..');
let tmp = '';

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'nimblewrite-linux-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(tmp, { recursive: true, force: true });
});

describe('the key file', () => {
  it('saves, reads back and removes the key', () => {
    const file = path.join(tmp, 'config', 'NimbleWrite', 'nvidia.key');
    expect(readKeyFile(file)).toBe('');
    writeKeyFile(file, 'nvapi-FAKE-file-0000000000');
    expect(readKeyFile(file) === 'nvapi-FAKE-file-0000000000').toBe(true);
    writeKeyFile(file, 'nvapi-FAKE-replaced-000000');
    expect(readKeyFile(file) === 'nvapi-FAKE-replaced-000000').toBe(true);
    expect(removeKeyFile(file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(removeKeyFile(file)).toBe(false);
  });

  it.runIf(posix)('is readable only by its owner', () => {
    const file = path.join(tmp, 'NimbleWrite', 'nvidia.key');
    writeKeyFile(file, 'nvapi-FAKE-mode-0000000000');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });
});

async function loadConfig(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  return import('../server/config');
}

describe('server config for the installed Linux copy', () => {
  it('reads the key from its file and offers key setup in the editor', async () => {
    const file = path.join(tmp, 'nvidia.key');
    writeKeyFile(file, 'nvapi-FAKE-linux-0000000000');
    const { config, keySetup } = await loadConfig({ NIMBLEWRITE_PACKAGED: '1', NIMBLEWRITE_KEY_FILE: file, NVIDIA_API_KEY: undefined, NIMBLEWRITE_IDLE_EXIT_MINUTES: '20' });
    expect(keySetup()).toBe('editor');
    expect(config.keyFile).toBe(path.resolve(file));
    expect(config.nim.apiKey === 'nvapi-FAKE-linux-0000000000').toBe(true);
    expect(config.idleExitMinutes).toBe(20);
  });

  it('keeps the Windows app and development as they were', async () => {
    let { config, keySetup } = await loadConfig({ NIMBLEWRITE_PACKAGED: '1', NIMBLEWRITE_KEY_FILE: undefined, NIMBLEWRITE_IDLE_EXIT_MINUTES: undefined });
    expect(keySetup()).toBe('desktop');
    expect(config.idleExitMinutes).toBe(0);
    // A key file outside an installed copy is ignored: development uses .env.
    ({ config, keySetup } = await loadConfig({ NIMBLEWRITE_PACKAGED: undefined, NIMBLEWRITE_KEY_FILE: path.join(tmp, 'nvidia.key') }));
    expect(keySetup()).toBe('env');
    expect(config.keyFile).toBe('');
  });
});

describe('Settings → NVIDIA API key (installed Linux copy)', () => {
  let app: Server | null = null;
  let nim: Server | null = null;
  let base = '';
  let keyFile = '';
  const seen: string[] = [];

  async function start(env: Record<string, string | undefined>) {
    seen.length = 0;
    // A fake NVIDIA: accepts any nvapi- key except one, and lists one model.
    nim = createServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      seen.push(auth.startsWith('Bearer ') ? 'bearer' : 'none');
      const status = auth === 'Bearer nvapi-FAKE-rejected-0000000000' ? 401 : auth.startsWith('Bearer nvapi-') ? 200 : 401;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }], data: [{ id: 'nvidia/fake-chat' }] }));
    });
    await new Promise<void>((resolve) => nim!.listen(0, '127.0.0.1', () => resolve()));
    keyFile = path.join(tmp, 'config', 'nvidia.key');
    for (const [k, v] of Object.entries({
      NIMBLEWRITE_DATA_DIR: path.join(tmp, 'data'),
      NIM_BASE_URL: `http://127.0.0.1:${(nim.address() as AddressInfo).port}`,
      NVIDIA_API_KEY: '',
      ...env,
    })) vi.stubEnv(k, v);
    vi.resetModules();
    const express = (await import('express')).default;
    const { dataRouter } = await import('../server/routes/data');
    const { errorHandler } = await import('../server/errors');
    const { loadStore } = await import('../server/store');
    await loadStore();
    const server = express();
    server.use(express.json());
    server.use('/api', dataRouter);
    server.use(errorHandler);
    await new Promise<void>((resolve) => {
      app = server.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${(app!.address() as AddressInfo).port}/api`;
  }

  afterEach(async () => {
    for (const s of [app, nim]) await new Promise<void>((resolve) => (s ? s.close(() => resolve()) : resolve()));
    app = nim = null;
  });

  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, text, body: (text ? JSON.parse(text) : null) as Record<string, unknown> | null };
  };

  it('tests the key, saves it only when NVIDIA accepts it, and never sends it back', async () => {
    await start({ NIMBLEWRITE_PACKAGED: '1', NIMBLEWRITE_KEY_FILE: path.join(tmp, 'config', 'nvidia.key'), NIMBLEWRITE_IDLE_EXIT_MINUTES: '20' });
    let health = await call('GET', '/health');
    expect(health.body).toMatchObject({ packaged: true, keySetup: 'editor', heartbeatSeconds: 60, nimConfigured: false });

    expect((await call('POST', '/setup/key', { key: 'not a key' })).body).toMatchObject({ ok: false, reason: 'invalid' });
    const rejected = await call('POST', '/setup/key', { key: 'nvapi-FAKE-rejected-0000000000' });
    expect(rejected.body).toMatchObject({ ok: false, reason: 'rejected' });
    expect(existsSync(keyFile)).toBe(false);

    const saved = await call('POST', '/setup/key', { key: 'nvapi-FAKE-accepted-0000000000' });
    expect(saved.body).toMatchObject({ ok: true });
    expect(saved.text.includes('FAKE-accepted')).toBe(false);
    expect(readFileSync(keyFile, 'utf8').trim() === 'nvapi-FAKE-accepted-0000000000').toBe(true);
    health = await call('GET', '/health');
    expect(health.body?.nimConfigured).toBe(true);
    expect(health.text.includes('FAKE-accepted')).toBe(false);
    // The new key is the one now used for NVIDIA calls.
    expect((await call('GET', '/models')).text).toContain('nvidia/fake-chat');
    expect(seen.at(-1)).toBe('bearer');

    expect((await call('DELETE', '/setup/key')).status).toBe(204);
    expect(existsSync(keyFile)).toBe(false);
    expect((await call('GET', '/health')).body?.nimConfigured).toBe(false);
  });

  it.each([
    ['the Windows app', { NIMBLEWRITE_PACKAGED: '1', NIMBLEWRITE_KEY_FILE: undefined }, 'desktop'],
    ['development', { NIMBLEWRITE_PACKAGED: undefined, NIMBLEWRITE_KEY_FILE: undefined }, 'env'],
  ])("doesn't exist in %s", async (_name, env, setup) => {
    await start(env);
    expect((await call('GET', '/health')).body).toMatchObject({ keySetup: setup, heartbeatSeconds: 0 });
    expect((await call('POST', '/setup/key', { key: 'nvapi-FAKE-accepted-0000000000' })).status).toBe(404);
    expect((await call('DELETE', '/setup/key')).status).toBe(404);
    expect(seen).toEqual([]);
  });
});

describe('the Linux package', () => {
  it('writes tarballs with exact modes and long paths, readable by any tar', () => {
    const long = `NimbleWrite-9.9.9-linux-x64/app/web/assets/${'deep/'.repeat(30)}file-with-a-long-name.js`;
    const gz = createTarGz(
      [
        { path: 'NimbleWrite-9.9.9-linux-x64', dir: true, mode: 0o755 },
        { path: 'NimbleWrite-9.9.9-linux-x64/install.sh', data: Buffer.from('#!/usr/bin/env bash\n'), mode: 0o755 },
        { path: 'NimbleWrite-9.9.9-linux-x64/README.txt', data: Buffer.from('hello\n'), mode: 0o644 },
        { path: long, data: Buffer.alloc(1025, 7), mode: 0o644 },
      ],
      1_700_000_000,
    );
    const entries = readTarGz(gz);
    expect(entries.map((e) => [e.path.replace(/\/$/, ''), e.type, e.mode.toString(8)])).toEqual([
      ['NimbleWrite-9.9.9-linux-x64', 'dir', '755'],
      ['NimbleWrite-9.9.9-linux-x64/install.sh', 'file', '755'],
      ['NimbleWrite-9.9.9-linux-x64/README.txt', 'file', '644'],
      [long, 'file', '644'],
    ]);
    expect(entries[3].data.equals(Buffer.alloc(1025, 7))).toBe(true);
    // Every header's checksum is valid (tar refuses the archive otherwise).
    const raw = gunzipSync(gz);
    for (let off = 0; off < raw.length - 1024; ) {
      const h = raw.subarray(off, off + 512);
      if (h.every((b) => b === 0)) break;
      const stated = parseInt(h.subarray(148, 154).toString('ascii'), 8);
      let sum = 0;
      for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
      expect(sum).toBe(stated);
      off += 512 + Math.ceil(parseInt(h.subarray(124, 135).toString('ascii'), 8) / 512) * 512;
    }
    // Same input, same bytes: rebuilding a commit gives the same package.
    expect(createTarGz([{ path: 'a', data: Buffer.from('x'), mode: 0o644 }], 1).equals(createTarGz([{ path: 'a', data: Buffer.from('x'), mode: 0o644 }], 1))).toBe(true);
  });

  it.each(['install.sh', 'nimblewrite'])('ships %s as a bash script with Unix line endings', (name) => {
    const text = readFileSync(path.join(ROOT, 'installer', 'linux', name), 'utf8').replace(/\r\n/g, '\n');
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text).toContain('set -euo pipefail');
    // The whole script is read before main runs, so the uninstaller can delete its own folder.
    expect(text.trimEnd().endsWith('main "$@"\nexit')).toBe(true);
  });

  it('keeps the launcher from passing a stray key or NODE_OPTIONS to the server', () => {
    const launcher = readFileSync(path.join(ROOT, 'installer', 'linux', 'nimblewrite'), 'utf8');
    expect(launcher).toMatch(/env -u NODE_OPTIONS -u NVIDIA_API_KEY/);
    expect(launcher).toContain('NIMBLEWRITE_KEY_FILE="$KEY_FILE"');
    expect(launcher).toContain('NIMBLEWRITE_PACKAGED=1');
  });
});
