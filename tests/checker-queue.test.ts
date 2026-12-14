// Settings changed while checks are still running: the paragraphs waiting their turn must be re-queued under the new
// settings, not sent with the old ones and left "checking" for ever.
import { describe, expect, it, vi } from 'vitest';
import { Checker, type CheckerContext, type CheckerStatus } from '../src/editor/checker';

const calls: { dialect: string; ids: string[]; resolve: () => void }[] = [];

vi.mock('../src/api', () => ({
  api: {
    check: (paragraphs: { id: string }[], options: { dialect: string }) =>
      new Promise((resolve) => {
        const ids = paragraphs.map((p) => p.id);
        calls.push({ dialect: options.dialect, ids, resolve: () => resolve({ results: ids.map((id) => ({ id, issues: [] })) }) });
      }),
  },
}));
vi.mock('../src/editor/suggestions', () => ({ getSuggestions: () => ({ items: [] }), setSuggestions: () => {} }));
// Six paragraphs, each long enough to be a batch of its own.
vi.mock('../src/editor/blocks', () => ({
  extractBlocks: () => Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, from: i * 2000, text: `Paragraph ${i} ${'word '.repeat(240)}` })),
}));

describe('Checker queue', () => {
  it('re-checks waiting paragraphs with the new settings and finishes', async () => {
    let dialect = 'en-GB';
    const status: CheckerStatus[] = [];
    const editor = { isDestroyed: false, state: { doc: {} }, view: { state: {} } };
    const context = () =>
      ({ dialect, goals: {}, categories: { correctness: true }, dictionary: [], styleRules: [], localRules: false, dismissed: new Set(), model: 'm', instructions: '', mutedTypes: [] }) as unknown as CheckerContext;
    const checker = new Checker(editor as never, context, (s) => status.push(s));

    checker.run(); // three requests go out, three batches wait
    dialect = 'en-US';
    checker.run();
    for (let i = 0; i < calls.length; i++) {
      calls[i].resolve();
      await new Promise((r) => setTimeout(r, 0));
    }

    const sent = (d: string) => calls.filter((c) => c.dialect === d).flatMap((c) => c.ids).sort();
    expect(sent('en-GB')).toEqual(['k0', 'k1', 'k2']); // the waiting ones were never sent with the old dialect
    expect(sent('en-US')).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5']);
    expect(status.at(-1)).toEqual({ state: 'idle', pending: 0 });
    checker.destroy();
  });
});
