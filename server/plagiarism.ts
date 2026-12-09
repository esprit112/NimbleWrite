// Originality checking by word-shingle overlap against your other documents, pasted sources,
// fetched URLs and (optionally) web search results.
import type { PlagiarismResult, PlagiarismSource } from '../shared/types';
import { sentences, words } from '../shared/text';
import { allLiveDocs } from './store';
import { config } from './config';
import { fetchPage, isHttpUrl, webSearch } from './web';

const K = 6;

interface Token {
  w: string;
  start: number;
  end: number;
}

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)) {
    out.push({ w: m[0].toLowerCase().replace(/’/g, "'"), start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** The K-word shingle starting at each token (one fewer than K at the end, so index i = shingle at token i). */
function shingleKeys(t: Token[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i + K <= t.length; i++) {
    let key = t[i].w;
    for (let j = 1; j < K; j++) key += ` ${t[i + j].w}`;
    keys.push(key);
  }
  return keys;
}

function shingleSet(text: string): Set<string> {
  return new Set(shingleKeys(tokenize(text)));
}

/**
 * Character ranges of `text` covered by shingles that also occur in the source. `keys` are the text's own shingles,
 * worked out once per check rather than once per source.
 */
function matchedRanges(tokens: Token[], keys: string[], source: Set<string>): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < keys.length; i++) {
    if (!source.has(keys[i])) continue;
    const start = tokens[i].start;
    const end = tokens[i + K - 1].end;
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}

/**
 * Share of tokens that sit inside one of the ranges. Linear after a sort: ranges always start and end on token
 * boundaries, so merging overlapping ones can't make a token count that wasn't inside a single range before.
 */
function coverage(tokens: Token[], ranges: Array<[number, number]>): number {
  if (!tokens.length || !ranges.length) return 0;
  const merged: Array<[number, number]> = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  let covered = 0;
  let r = 0;
  for (const t of tokens) {
    while (r < merged.length && merged[r][1] < t.end) r++;
    if (r === merged.length) break;
    if (t.start >= merged[r][0]) covered++;
  }
  return covered / tokens.length;
}

function distinctiveSentences(text: string, n: number): string[] {
  return sentences(text)
    .map((s) => ({ s, score: words(s).filter((w) => w.length > 6).length + Math.min(words(s).length, 30) / 3 }))
    .filter((x) => words(x.s).length >= 8)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.s.split(/\s+/).slice(0, 14).join(' '));
}

export interface PlagiarismInput {
  text: string;
  docId?: string;
  includeDocs: boolean;
  sources: { title?: string; text?: string; url?: string }[];
  web: boolean;
}

export async function checkPlagiarism(input: PlagiarismInput): Promise<PlagiarismResult> {
  const tokens = tokenize(input.text);
  if (tokens.length < K) {
    return { overall: 0, sources: [], webSearch: 'skipped', checkedSources: 0, note: 'Write at least a couple of sentences to check originality.' };
  }

  const candidates: { title: string; url?: string; kind: PlagiarismSource['kind']; docId?: string; text: string }[] = [];
  if (input.includeDocs) {
    for (const d of allLiveDocs()) {
      if (d.id === input.docId || !d.text.trim()) continue;
      candidates.push({ title: d.title, kind: 'doc', docId: d.id, text: d.text });
    }
  }

  const errors: string[] = [];
  // Linked sources are fetched at the same time, then added in the order they were given.
  const given = await Promise.all(
    input.sources.slice(0, 10).map(async (s) => {
      if (s.text?.trim()) return { title: s.title || 'Pasted source', kind: 'pasted' as const, text: s.text };
      if (!s.url || !isHttpUrl(s.url)) return null;
      try {
        const page = await fetchPage(s.url);
        return { title: s.title || page.title || s.url, url: page.url, kind: 'pasted' as const, text: page.text };
      } catch (e) {
        errors.push(`${s.url}: ${(e as Error).message}`);
        return null;
      }
    }),
  );
  for (const c of given) if (c) candidates.push(c);

  let webSearchState: PlagiarismResult['webSearch'] = 'skipped';
  if (input.web) {
    if (!config.braveKey) webSearchState = 'not_configured';
    else {
      try {
        // Searches run one after another (search APIs rate-limit), then every page found is fetched at once.
        const seen = new Map<string, { title: string; url: string; snippet: string }>();
        for (const q of distinctiveSentences(input.text, 3)) {
          for (const hit of await webSearch(`"${q}"`, 4)) {
            if (seen.has(hit.url) || seen.size >= 6) continue;
            seen.set(hit.url, hit);
          }
        }
        const pages = await Promise.all(
          [...seen.values()].map(async (hit) => {
            try {
              const page = await fetchPage(hit.url, 8000);
              return { title: hit.title || page.title, url: page.url, kind: 'web' as const, text: page.text };
            } catch {
              return { title: hit.title, url: hit.url, kind: 'web' as const, text: hit.snippet };
            }
          }),
        );
        candidates.push(...pages);
        webSearchState = 'used';
      } catch (e) {
        webSearchState = 'failed';
        errors.push((e as Error).message);
      }
    }
  }

  const results: PlagiarismSource[] = [];
  const allRanges: Array<[number, number]> = [];
  const keys = shingleKeys(tokens);
  for (const c of candidates) {
    const ranges = matchedRanges(tokens, keys, shingleSet(c.text));
    if (!ranges.length) continue;
    allRanges.push(...ranges);
    results.push({
      title: c.title,
      url: c.url,
      kind: c.kind,
      docId: c.docId,
      similarity: Math.round(coverage(tokens, ranges) * 100),
      passages: ranges.slice(0, 20).map(([a, b]) => ({ offset: a, length: b - a, text: input.text.slice(a, b) })),
    });
  }
  results.sort((a, b) => b.similarity - a.similarity);
  return {
    overall: Math.round(coverage(tokens, allRanges) * 100),
    sources: results.slice(0, 15),
    webSearch: webSearchState,
    checkedSources: candidates.length,
    note: errors.length ? `Some sources could not be checked: ${errors.slice(0, 3).join('; ')}` : undefined,
  };
}
