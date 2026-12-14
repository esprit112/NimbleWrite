// A rewrite that hits the model's output limit stops early. The server has to say so, and the web client has to pass it
// on, or "Replace" would swap the writer's text for part of it.
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const realFetch = globalThis.fetch;
let finish = 'length';
let server: Server;
let base = '';
let data = '';

beforeAll(async () => {
  data = mkdtempSync(path.join(tmpdir(), 'nw-truncated-'));
  vi.stubEnv('NIMBLEWRITE_PACKAGED', '1');
  vi.stubEnv('NIMBLEWRITE_DATA_DIR', data);
  vi.stubEnv('NVIDIA_API_KEY', 'test-key');
  vi.resetModules();
  const { aiRouter } = await import('../server/routes/ai');
  const app = express();
  app.use(express.json());
  app.use('/api/ai', aiRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // NVIDIA is faked; calls to the app above go through untouched.
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/')) return realFetch(base + url, init);
    if (url.startsWith(base)) return realFetch(input, init);
    const chunk = (delta: object, reason: string | null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\n`;
    return Promise.resolve(new Response(`${chunk({ content: 'Only the first half' }, null)}${chunk({}, finish)}data: [DONE]\n\n`));
  });
});

afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
});

describe('cut-off rewrites', () => {
  it.each([
    ['length', true],
    ['stop', false],
  ])('finish_reason %s is reported as truncated: %s', async (reason, truncated) => {
    finish = reason;
    const { streamWrite } = await import('../src/api');
    const result = await streamWrite({ task: 'improve', text: 'Some text' }, () => {});
    expect(result.text).toBe('Only the first half');
    expect(result.truncated).toBe(truncated);
  });
});
