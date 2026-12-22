/** EXPERIMENT ONLY: shard.ts <files> <timings.json> <i/n>: the i-th of n even parts (longest file first, to the part with the least so far). */
import { readFileSync } from 'node:fs';
const [list = '', timings = '', shard = '1/1'] = Bun.argv.slice(2);
const [at = 1, count = 1] = shard.split('/').map(Number);
const ms = (JSON.parse(readFileSync(timings, 'utf8')) as { files: Record<string, number> }).files;
const parts = Array.from({ length: count }, () => ({ sum: 0, files: [] as string[] }));
const files = readFileSync(list, 'utf8').split('\n').filter(Boolean);
for (const file of files.toSorted((a, b) => (ms[b] ?? 2_000) - (ms[a] ?? 2_000) || a.localeCompare(b))) {
  const least = parts.reduce((a, b) => (b.sum < a.sum ? b : a));
  least.sum += ms[file] ?? 2_000;
  least.files.push(file);
}
console.log((parts[at - 1]?.files ?? []).join('\n'));
