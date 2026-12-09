// Behaviour checks for the speed and memory fixes: each faster path must give the same answers as before.
import { describe, expect, it } from 'vitest';
import { visibleText } from '../server/nim';
import { checkPlagiarism } from '../server/plagiarism';
import { runLocalRules } from '../shared/rules';

describe('visibleText (streamed replies)', () => {
  it('passes plain text through, trimming only leading space', () => {
    expect(visibleText('  Hello there ', false)).toBe('Hello there ');
  });
  it('hides finished and unfinished think blocks', () => {
    expect(visibleText('<think>plan</think>Answer', false)).toBe('Answer');
    expect(visibleText('Answer<THINK>still thinking', true)).toBe('Answer');
  });
  it('holds back a partly streamed <think tag until it is complete, in any case', () => {
    expect(visibleText('Answer <Thi', false)).toBe('Answer ');
    expect(visibleText('Answer <', false)).toBe('Answer ');
    expect(visibleText('Answer <Thi', true)).toBe('Answer <Thi');
    expect(visibleText('a < b', false)).toBe('a < b');
  });
});

describe('plagiarism coverage with overlapping sources', () => {
  const a = 'The industrial revolution transformed manufacturing across Britain as steam power replaced hand tools';
  const b = 'steam power replaced hand tools and new factories drew workers from the countryside into rapidly growing towns';
  const text = `I wrote this opening myself today. ${a} and new factories drew workers from the countryside into rapidly growing towns. My own closing words follow here.`;

  it('counts each word once, inside some single matched passage, as the straightforward count does', async () => {
    const r = await checkPlagiarism({ text, includeDocs: false, web: false, sources: [{ title: 'A', text: a }, { title: 'B', text: b }] });
    expect(r.sources.map((s) => s.title).sort()).toEqual(['A', 'B']);
    const ranges = r.sources.flatMap((s) => s.passages.map((p) => [p.offset, p.offset + p.length] as const));
    const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)].map((m) => [m.index!, m.index! + m[0].length] as const);
    const covered = tokens.filter(([s, e]) => ranges.some(([x, y]) => s >= x && e <= y)).length;
    expect(r.overall).toBe(Math.round((covered / tokens.length) * 100));
    expect(r.overall).toBeGreaterThan(50);
    expect(r.overall).toBeLessThan(100);
  });
});

describe('style-guide rules (compiled patterns are reused)', () => {
  const rule = (caseSensitive: boolean) => ({ id: 'r', find: 'Email', replace: 'email', caseSensitive });
  it('keeps case-sensitive and case-insensitive versions of the same rule apart', () => {
    const text = 'Send an EMAIL or an Email.';
    const run = (cs: boolean) => runLocalRules(text, { dialect: 'en-GB', styleRules: [rule(cs)], mechanics: false }).filter((i) => i.type === 'style_guide');
    expect(run(true).map((i) => i.original)).toEqual(['Email']);
    expect(run(false).map((i) => i.original)).toEqual(['EMAIL', 'Email']);
    // Running again gives the same result (a shared global regex must not carry lastIndex between calls).
    expect(run(false).map((i) => i.original)).toEqual(['EMAIL', 'Email']);
  });
});
