// Scratch measurement, never merged: a search over 150,000 rows through the real index on a real worker.
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKER_STATE_KEY, workerState } from '@ferretry/kernel/worker';
import { RegistryFindIndexState } from '../contract/storage.ts';
import { openFindStore } from '../daemon/adapters/find/index-store.ts';
import type { FindSearch } from '../daemon/lib/find/port.ts';

const home = await mkdtemp(join(tmpdir(), 'fy-find-perf-'));
const path = join(home, 'i.sqlite');
const db = workerState({ [WORKER_STATE_KEY]: [{ file: RegistryFindIndexState, path, label: 'x' }] }).sqlite(RegistryFindIndexState);
const store = openFindStore(db);
const words = ['pdf', 'server', 'tool', 'cloud', 'data', 'git', 'search', 'image', 'mail', 'sheet', 'code', 'test'];
const word = (n: number) => words[n % words.length];
let at = performance.now();
for (const [list, type] of [['nix', 'public'], ['mcp-registry', 'public']] as const) {
  const generation = store.begin({ id: list, name: list, type });
  for (let base = 0; base < 75_000; base += 500)
    store.add(list, generation, Array.from({ length: 500 }, (_, i) => {
      const n = base + i;
      const name = `com.org${n % 900}/${word(n)}-${word(n * 7)}-${n}`;
      return { key: name, kind: n % 50 === 0 ? 'skill' as const : 'mcp' as const, name, summary: `A ${word(n * 3)} ${word(n * 5)} helper that does many useful things for a person or an agent, number ${n}.`, screens: false, match: `public:${name}` };
    }));
  store.commit(list, generation, '2026-12-19T20:00:00Z');
}
console.log(`fill 150000 rows: ${(performance.now() - at).toFixed(0)} ms`);
store.setInstalled(Array.from({ length: 200 }, (_, n) => ({ match: `public:com.org${n % 900}/${word(n)}-${word(n * 7)}-${n}`, version: '1' })));
const cases: readonly (readonly [string, Partial<FindSearch>])[] = [
  ['browse', {}],
  ['common word', { q: 'server' }],
  ['prefix', { q: 'pdf' }],
  ['rare text', { q: 'number 149999' }],
  ['no match', { q: 'zzzzqqq' }],
  ['one letter', { q: 'a' }],
  ['kind skill', { q: 'pdf', kind: 'skill' }],
  ['one list', { q: 'git', list: 'nix' }],
  ['kind with none', { kind: 'plugin' }],
];
for (const [label, more] of cases) {
  const times: number[] = [];
  let found = 0;
  for (let i = 0; i < 7; i += 1) {
    at = performance.now();
    const answer = store.search({ q: '', installedOnly: false, includeYours: true, limit: 50, ...more });
    times.push(performance.now() - at);
    if (!answer.stale) found = answer.hits.length;
  }
  times.sort((a, b) => a - b);
  console.log(`${label}: median ${times[3]?.toFixed(1)} ms, worst ${times[6]?.toFixed(1)} ms, ${found} rows`);
}
db.close();
const size = (await stat(path)).size;
at = performance.now();
const again = workerState({ [WORKER_STATE_KEY]: [{ file: RegistryFindIndexState, path, label: 'x' }] }).sqlite(RegistryFindIndexState);
openFindStore(again);
console.log(`reopen with integrity check: ${(performance.now() - at).toFixed(0)} ms, file ${(size / 1e6).toFixed(0)} MB, rss ${(process.memoryUsage.rss() / 1e6).toFixed(0)} MB`);
again.close();
await rm(home, { recursive: true, force: true });
