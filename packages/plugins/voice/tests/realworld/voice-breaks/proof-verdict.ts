/**
 * The verdict of one proof call (`proof.sh`): reads the call's JSON line from the rig and says GREEN or RED, exit 0 or 1.
 *   bun proof-verdict.ts <breaks-cell.jsonl> [--needs-hole | --holes=<n>]
 * RED when no line was written, the call failed, the daemon's line is missing or says "not known", or `countsAgree` is not true in every part.
 * With `--needs-hole` a call with no hole at all in the rig's own count is "EMPTY" (exit 2): it proves nothing, so the caller tries another seed.
 * With `--holes=<n>` (a call whose way of sound was stopped n times on purpose) the rig must count EXACTLY n holes, the longest about a second (500 to 2000 ms),
 * and the daemon's gaps and pauses together must be n too: else RED. A stop that made no hole is RED, not empty: the stop is the proof's own work.
 */
import { readFileSync } from 'node:fs';

const [path, flag] = process.argv.slice(2);
if (path === undefined) {
  console.log('PROOF|RED|no file named');
  process.exit(1);
}
const lines = (() => {
  try {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(line => line.trim() !== '');
  } catch {
    return [];
  }
})();
const last = lines.at(-1);
if (last === undefined) {
  console.log('PROOF|RED|no line came at all');
  process.exit(1);
}
const result = JSON.parse(last) as {
  cell?: string;
  failed?: string;
  gapCount?: number;
  longestGapMs?: number;
  gapTotalMs?: number;
  daemonCounts?: Record<string, string | number | boolean>;
  countsAgree?: unknown;
};
const mine = `rig: holes=${String(result.gapCount)} longest=${String(result.longestGapMs)} ms total=${String(result.gapTotalMs)} ms`;
const d = result.daemonCounts;
const theirs =
  d === undefined
    ? 'daemon: no line'
    : `daemon: gaps=${String(d.gaps)} pauses=${String(d.pauses)} longestGap=${String(d.longestGapMs)} gapMs=${String(d.gapMs)} pauseMs=${String(d.pauseMs)} engine=${String(d.engine)} pace=${String(d.pace)}`;
function say(verdict: string, why: string): never {
  console.log(`PROOF|${verdict}|${result.cell ?? '?'}|${why}|${mine}|${theirs}`);
  process.exit(verdict === 'GREEN' ? 0 : verdict === 'EMPTY' ? 2 : 1);
}
if (result.failed !== undefined) say('RED', `the call failed: ${result.failed.slice(0, 80)}`);
if (d === undefined) say('RED', 'no counts line from the daemon');
const agree = result.countsAgree;
if (typeof agree === 'string' || agree === undefined || typeof agree !== 'object' || agree === null)
  say('RED', `no verdict: ${String(agree)}`);
const verdict = agree as Record<string, boolean>;
if (verdict.known !== true) say('RED', 'the daemon says "not known"');
const bad = ['sameCount', 'longestWithin50', 'totalWithin50'].filter(key => verdict[key] !== true);
if (bad.length > 0) say('RED', `does not agree: ${bad.join(', ')}`);
if (flag?.startsWith('--holes=') === true) {
  const want = Number(flag.slice('--holes='.length));
  const got = result.gapCount ?? -1;
  const longest = result.longestGapMs ?? 0;
  const theirCount = Number(d.gaps) + Number(d.pauses);
  if (got !== want) say('RED', `the rig counts ${String(got)} holes, ${String(want)} were made`);
  if (longest < 500 || longest > 2_000) say('RED', `the longest hole is ${String(longest)} ms, about 1000 was made`);
  if (theirCount !== want) say('RED', `the daemon counts ${String(theirCount)} holes, ${String(want)} were made`);
}
if (flag === '--needs-hole' && (result.gapCount ?? 0) === 0) say('EMPTY', 'the call had no hole: it proves nothing');
say(
  'GREEN',
  verdict.longestChecked === true ? 'agrees, longest checked' : 'agrees, longest skipped (a pause was seen)',
);
