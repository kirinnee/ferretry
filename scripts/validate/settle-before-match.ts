/**
 * The settle-before-match gate: a test file that runs cases concurrently never hands a PENDING promise to `.rejects` or
 * `.resolves`.
 *
 * WHY. Bun 1.4.4 runs those two matchers by re-entering the event loop inside the callback. The nested epoll wait
 * overwrites the ready list the outer loop is still walking, so a child's one-shot pipe HUP is lost: a git process
 * another case started has exited, but its stdout read never settles, until the 10 s product kill or the test timeout
 * (measured: 13 of 16 runs hung with the raw matcher, none of 8,000 with the promise settled first). It shows up only
 * where several cases overlap, which is what `.concurrent` is. `settled()` (`@ferretry/kernel/testing`) waits for the
 * promise first, so the matcher finds it settled and never spins. Bun 1.5.0 fixes the loop; this gate goes with the bump.
 *
 * WHAT COUNTS. A tracked `*.test.ts(x)` file with a code line that holds `.concurrent` (`it.concurrent(`,
 * `describe.concurrent.each(…)`) is read whole. In it, every `.rejects` / `.resolves` whose `expect(` argument does not
 * go through `await settled(…)` is a hit, named `path:line`. A file-level heuristic on purpose: it does not ask whether
 * THAT `.rejects` sits inside a concurrent body, because a serial case in a concurrent file overlaps its neighbours too.
 * Lines inside `//`, `/*` and `*` comments are skipped.
 *
 * THE ALLOW LIST. `settle-before-match.allow` is `path<TAB>reason`: a file another open change is making serial. A listed
 * file that no longer needs it is reported as a note and does not fail, so whichever of the two changes lands second
 * stays green; delete the line then.
 *
 * Exit codes follow the repo convention: 0 clean, 1 a violation, 2 a broken gate.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Hit {
  readonly line: number;
  readonly text: string;
}

const MATCHER = /\.(?:rejects|resolves)\b/gu;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/u;

/** This gate's own test plants raw matchers and a concurrent marker as string fixtures; it is data, not a test that runs them. */
const SELF_TEST = 'scripts/validate/settle-before-match.test.ts';

/** Whether `text` has a code line holding `.concurrent` (a comment that explains it does not count). */
export function runsConcurrently(text: string): boolean {
  return text.split('\n').some(line => !COMMENT.test(line) && /\.concurrent\b/u.test(line));
}

/** Every `.rejects` / `.resolves` in `text` whose `expect(` argument does not go through `await settled(`. */
export function unsettledMatchers(text: string): Hit[] {
  const lines = text.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const hits: Hit[] = [];
  for (const match of text.matchAll(MATCHER)) {
    const at = match.index;
    let line = starts.findLastIndex(start => start <= at);
    if (COMMENT.test(lines[line] ?? '')) continue;
    const open = text.lastIndexOf('expect(', at);
    const argument = open < 0 ? '' : text.slice(open + 'expect('.length, at);
    if (/^\s*\(\s*await\s+settled\(/u.test(argument)) continue;
    // The hit is named where the matcher is, which is the line a reader looks for.
    line = Math.max(line, 0);
    hits.push({ line: line + 1, text: (lines[line] ?? '').trim() });
  }
  return hits;
}

/** The files the allow list names, as written (`path<TAB>reason`; `#` lines are notes). */
export function allowedPaths(allow: string): string[] {
  return allow
    .split('\n')
    .filter(line => line.length > 0 && !line.startsWith('#') && line.includes('\t'))
    .map(line => line.slice(0, line.indexOf('\t')));
}

function main(root: string): number {
  const allowFile = join(root, 'scripts/validate/settle-before-match.allow');
  if (!existsSync(allowFile)) {
    console.error('❌ scripts/validate/settle-before-match.allow is missing');
    return 2;
  }
  const allowed = new Set(allowedPaths(readFileSync(allowFile, 'utf8')));
  const listed = spawnSync(
    'git',
    [
      'grep',
      '-l',
      '-E',
      '\\.concurrent\\b',
      '--',
      ':(glob)**/*.test.ts',
      ':(glob)**/*.test.tsx',
      `:(exclude)${SELF_TEST}`,
    ],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  if (listed.status !== 0 && listed.status !== 1) {
    console.error(
      `❌ git grep failed (exit ${listed.status}) while looking for concurrent test files:\n${listed.stderr}`,
    );
    return 2;
  }
  const candidates = listed.stdout.split('\n').filter(path => path.length > 0);
  const violations: string[] = [];
  const stale = new Set(allowed);
  let concurrent = 0;
  for (const path of candidates) {
    const text = readFileSync(join(root, path), 'utf8');
    if (!runsConcurrently(text)) continue;
    concurrent += 1;
    const hits = unsettledMatchers(text);
    if (hits.length === 0) continue;
    if (allowed.has(path)) {
      stale.delete(path);
      continue;
    }
    for (const hit of hits) violations.push(`${path}:${hit.line}: ${hit.text}`);
  }
  for (const path of stale)
    console.error(`note: settle-before-match.allow names ${path}, which needs no entry any more: delete the line`);
  if (violations.length > 0) {
    console.error(
      '❌ a `.rejects` / `.resolves` in a file that runs cases concurrently is handed a promise that may still be pending:',
    );
    for (const line of violations) console.error(`  ${line}`);
    console.error(`
Bun 1.4.4 spins the event loop inside those matchers and loses a child's pipe close: a git process another case started
has exited, but its read never settles (a 10 s stall, then a refused removal or a timeout). Settle the promise first:

  import { settled } from '@ferretry/kernel/testing';
  await expect((await settled(promise)).promise).rejects.toThrow('…');

Pass the promise, not a function. See packages/core/kernel/testing/settled.ts. A file another change is making serial
goes on scripts/validate/settle-before-match.allow with the reason.`);
    return 1;
  }
  console.log(`✅ every .rejects/.resolves in the ${concurrent} concurrent test files goes through settled()`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv[2] ?? process.cwd()));
