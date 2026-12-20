import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Candidate,
  type Proof,
  UNCHECKED,
  baseContains,
  checkProof,
  formatTrailer,
  missingLine,
  parseTrailer,
  readCandidates,
  scopeDigest,
  trailerValue,
  treeOf,
} from './local-proof-check.ts';

const ROOT = join(import.meta.dir, '..', '..');
const PR_LABEL = join(ROOT, 'scripts/local/pr-label.sh');
const LOCAL_PROOF = join(ROOT, 'scripts/ci/local-proof.sh');

const TREE = 'a'.repeat(40);
const OTHER_TREE = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const SCOPE = scopeDigest(['packages/plugins/x/tests/unit/a.test.ts', 'packages/core/kernel/tests/unit/b.test.ts']);

const proof = (over: Partial<Proof> = {}): Proof => ({
  version: 'v1',
  tree: TREE,
  base: BASE,
  scope: SCOPE,
  hooks: 'pass',
  unit: 'pass:12/345',
  by: 'mxscy2hi-f5454f89',
  at: '2026-12-18T10:20:30Z',
  ...over,
});
const message = (subject: string, over: Partial<Proof> = {}, extra = ''): string =>
  `${subject}\n\nbody text\n\n${extra}Local-Proof: ${formatTrailer(proof(over))}\n`;
const commit = (sha: string, tree: string, text: string): Candidate => ({ sha: sha.repeat(40), tree, message: text });
const baseHas = (known: string[]) => (sha: string) => known.includes(sha);

describe('the trailer', () => {
  test('formats and parses back to the same proof', () => {
    const parsed = parseTrailer(formatTrailer(proof()));
    expect(parsed).toEqual({ ok: true, proof: proof() });
  });

  const refused: [string, Partial<Proof>][] = [
    ['a tree that is not hex', { tree: 'nothex' }],
    ['a scope that is not a sha-256', { scope: 'abc' }],
    ['a unit field that is not pass:<files>/<tests>', { unit: 'pass' }],
    ['hooks that did not pass', { hooks: 'fail' as 'pass' }],
    ['an at that is not a date', { at: 'yesterday' }],
    ['a different version', { version: 'v2' as 'v1' }],
  ];
  test.each(refused)('refuses %s', (_name, over) => {
    // formatTrailer checks too, so build the text by hand.
    const text = `${over.version ?? 'v1'} tree=${over.tree ?? TREE} base=${BASE} scope=${over.scope ?? SCOPE} hooks=${over.hooks ?? 'pass'} unit=${over.unit ?? 'pass:1/2'} by=x at=${over.at ?? '2026-12-18T10:20:30Z'}`;
    expect(parseTrailer(text).ok).toBe(false);
    expect(() => formatTrailer(proof(over))).toThrow();
  });

  test('refuses a missing field, an unknown key, a repeated key and a bare word', () => {
    const full = formatTrailer(proof());
    expect(parseTrailer(full.replace(/ hooks=pass/, '')).ok).toBe(false);
    expect(parseTrailer(`${full} extra=1`).ok).toBe(false);
    expect(parseTrailer(`${full} by=again`).ok).toBe(false);
    expect(parseTrailer(`${full} bare`).ok).toBe(false);
  });

  test('is read from the last paragraph, last one wins, and a folded value is joined', () => {
    const value = formatTrailer(proof());
    const folded = value.replace(' hooks=pass', '\n  hooks=pass');
    expect(trailerValue(`feat: x\n\nLocal-Proof: ${folded}\n`)).toBe(value);
    expect(trailerValue(`feat: x\n\nLocal-Proof: old\nLocal-Proof: ${value}\n`)).toBe(value);
    // A trailer-looking line in the body is not a trailer: the last paragraph decides.
    expect(trailerValue(`feat: x\n\nLocal-Proof: ${value}\n\nplain closing paragraph\n`)).toBeUndefined();
    expect(trailerValue('feat: x\n')).toBeUndefined();
    expect(trailerValue('')).toBeUndefined();
  });
});

describe('the scope digest', () => {
  test('does not depend on order or a leading ./, and changes with the list', () => {
    expect(scopeDigest(['b.test.ts', 'a.test.ts'])).toBe(scopeDigest(['./a.test.ts', './b.test.ts']));
    expect(scopeDigest(['a.test.ts'])).not.toBe(scopeDigest(['a.test.ts', 'b.test.ts']));
    expect(scopeDigest(['a.test.ts'])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('checkProof', () => {
  const ok = { headTree: TREE, baseHas: baseHas([BASE]), scope: SCOPE };

  test('accepts a proof on the head (the amend form)', () => {
    const head = commit('1', TREE, message('feat(x): y'));
    const result = checkProof({ ...ok, candidates: [head] });
    expect(result).toMatchObject({ ok: true, from: head.sha });
  });

  test('accepts the empty-commit form: the proof is on the head, whose tree is the parent’s', () => {
    const proofCommit = commit('2', TREE, message('chore(proof): local proof'));
    const feature = commit('3', TREE, 'feat(x): y\n');
    expect(checkProof({ ...ok, candidates: [proofCommit, feature] })).toMatchObject({
      ok: true,
      from: proofCommit.sha,
    });
  });

  test('accepts a head that sits on a proof commit of the same tree (a later empty commit with no trailer)', () => {
    const later = commit('4', TREE, 'chore: nudge\n');
    const proofCommit = commit('2', TREE, message('chore(proof): local proof'));
    expect(checkProof({ ...ok, candidates: [later, proofCommit] })).toMatchObject({ ok: true, from: proofCommit.sha });
  });

  test('tree mismatch: the proof is for an older tree', () => {
    const head = commit('1', TREE, 'fix(x): one more change\n');
    const old = commit('2', OTHER_TREE, message('feat(x): y', { tree: OTHER_TREE }));
    const result = checkProof({ ...ok, candidates: [head, old] });
    expect(result).toEqual({
      ok: false,
      line: `no local proof for tree ${TREE}: run task ci:prove and push`,
      reason: `the newest proof (${old.sha.slice(0, 12)}) is for tree ${OTHER_TREE}, not ${TREE}`,
    });
  });

  test('tree mismatch: a trailer that names another tree than its own commit holds', () => {
    const head = commit('1', TREE, message('feat(x): y', { tree: OTHER_TREE }));
    const result = checkProof({ ...ok, candidates: [head] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(`is for tree ${OTHER_TREE}`);
  });

  test('base not ancestor: the proof was made on a base the current base does not hold', () => {
    const result = checkProof({ ...ok, baseHas: baseHas([]), candidates: [commit('1', TREE, message('feat: y'))] });
    expect(result).toMatchObject({ ok: false, line: missingLine(TREE) });
    if (!result.ok) expect(result.reason).toContain('not an ancestor of the current base');
  });

  test('scope digest mismatch: CI would select other tests', () => {
    const other = scopeDigest(['packages/plugins/z/tests/unit/z.test.ts']);
    const result = checkProof({ ...ok, scope: other, candidates: [commit('1', TREE, message('feat: y'))] });
    expect(result).toMatchObject({ ok: false, line: missingLine(TREE) });
    if (!result.ok) expect(result.reason).toContain('not the scope CI computes');
  });

  test('a scope list that could not be computed is a failure, never a pass', () => {
    const result = checkProof({ ...ok, scope: undefined, candidates: [commit('1', TREE, message('feat: y'))] });
    expect(result).toMatchObject({ ok: false, line: missingLine(TREE) });
    if (!result.ok) expect(result.reason).toContain('could not be computed');
  });

  test('missing trailer', () => {
    const result = checkProof({
      ...ok,
      candidates: [commit('1', TREE, 'feat(x): y\n'), commit('2', TREE, 'feat(x): z\n')],
    });
    expect(result).toEqual({
      ok: false,
      line: `no local proof for tree ${TREE}: run task ci:prove and push`,
      reason: 'no commit on this branch carries a Local-Proof trailer',
    });
  });

  test('no commit at all (a head the base already holds) has nothing proved', () => {
    expect(checkProof({ ...ok, candidates: [] })).toMatchObject({ ok: false, line: missingLine(TREE) });
  });

  test('a malformed trailer is a failure that names the field', () => {
    const bad = commit('1', TREE, `feat: y\n\nLocal-Proof: v1 tree=${TREE} oops\n`);
    const result = checkProof({ ...ok, candidates: [bad] });
    expect(result).toMatchObject({ ok: false, line: missingLine(TREE) });
    if (!result.ok) expect(result.reason).toContain('malformed');
  });

  test('a malformed newest trailer does not hide an older valid one of the same tree', () => {
    const bad = commit('1', TREE, `feat: y\n\nLocal-Proof: v1 tree=${TREE} oops\n`);
    const good = commit('2', TREE, message('chore(proof): local proof'));
    expect(checkProof({ ...ok, candidates: [bad, good] })).toMatchObject({ ok: true, from: good.sha });
  });

  test('the scope can be left uncompared (task pr:ready has no checkout of the head); every other field still counts', () => {
    const head = commit('1', TREE, message('feat: y', { scope: 'd'.repeat(64) }));
    expect(checkProof({ ...ok, scope: UNCHECKED, candidates: [head] }).ok).toBe(true);
    expect(checkProof({ ...ok, scope: UNCHECKED, baseHas: baseHas([]), candidates: [head] }).ok).toBe(false);
    expect(checkProof({ ...ok, scope: UNCHECKED, candidates: [commit('1', TREE, 'x\n')] }).ok).toBe(false);
  });

  test('the failure line is exactly the sentence the author is told', () => {
    expect(missingLine('abc123')).toBe('no local proof for tree abc123: run task ci:prove and push');
  });
});

// ─── real git: the two forms `local-proof.sh` writes, read back ──────────────────────────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const sh = (cwd: string, args: string[], env: Record<string, string> = {}) => {
  const run = spawnSync(args[0] as string, args.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: run.status, out: run.stdout ?? '', err: run.stderr ?? '' };
};
const git = (cwd: string, ...args: string[]): string => {
  const run = sh(cwd, [
    'git',
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    ...args,
  ]);
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.err}${run.out}`);
  return run.out.trim();
};
const repo = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-local-proof-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'rebuild/5.0-after');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'chore: base');
  return dir;
};
const feature = (dir: string, text = 'two\n'): void => {
  git(dir, 'switch', '-q', '-c', 'feat');
  writeFileSync(join(dir, 'b.txt'), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'feat(x): add b');
};
/** The trailer for the repo's current head, as `local-proof-check.ts trailer` writes it (the scope digest is fixed here). */
const trailerFor = (dir: string, over: Partial<Proof> = {}): string =>
  formatTrailer(
    proof({
      tree: git(dir, 'rev-parse', 'HEAD^{tree}'),
      base: git(dir, 'merge-base', 'rebuild/5.0-after', 'HEAD'),
      ...over,
    }),
  );
const check = (dir: string, scope: string | undefined = SCOPE) => {
  const tree = treeOf(dir, 'HEAD');
  const read = readCandidates(dir, 'rebuild/5.0-after', 'HEAD');
  if (tree === undefined || 'error' in read) throw new Error('unreadable repo');
  return checkProof({
    headTree: tree,
    candidates: read.candidates,
    baseHas: sha => baseContains(dir, 'rebuild/5.0-after', sha),
    scope,
  });
};

describe('the two forms, over real git', () => {
  test('amend form: --amend --no-edit --trailer keeps the tree and the proof reads back', () => {
    const dir = repo();
    feature(dir);
    expect(check(dir).ok).toBe(false);
    const treeBefore = git(dir, 'rev-parse', 'HEAD^{tree}');
    git(dir, 'commit', '-q', '--amend', '--no-edit', '--trailer', `Local-Proof: ${trailerFor(dir)}`);
    expect(git(dir, 'rev-parse', 'HEAD^{tree}')).toBe(treeBefore);
    const result = check(dir);
    expect(result).toMatchObject({ ok: true, from: git(dir, 'rev-parse', 'HEAD') });
  });

  test('empty-commit form: the proof is on a chore(proof) commit and the head after it', () => {
    const dir = repo();
    feature(dir);
    const featureSha = git(dir, 'rev-parse', 'HEAD');
    git(
      dir,
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'chore(proof): local proof',
      '--trailer',
      `Local-Proof: ${trailerFor(dir)}`,
    );
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(featureSha);
    expect(check(dir)).toMatchObject({ ok: true, from: git(dir, 'rev-parse', 'HEAD') });
    // A later empty commit without a trailer still has the same tree, so the proof below it counts.
    const proofSha = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'chore: nudge');
    expect(check(dir)).toMatchObject({ ok: true, from: proofSha });
  });

  test('tree mismatch: a change after the proof leaves no proof of the new tree', () => {
    const dir = repo();
    feature(dir);
    git(dir, 'commit', '-q', '--amend', '--no-edit', '--trailer', `Local-Proof: ${trailerFor(dir)}`);
    writeFileSync(join(dir, 'b.txt'), 'three\n');
    git(dir, 'commit', '-q', '-am', 'fix(x): change b');
    const result = check(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.line).toBe(missingLine(git(dir, 'rev-parse', 'HEAD^{tree}')));
  });

  test('base not ancestor: a proof made on a base the base branch never held', () => {
    const dir = repo();
    feature(dir);
    git(dir, 'switch', '-q', '--orphan', 'elsewhere');
    writeFileSync(join(dir, 'z.txt'), 'z\n');
    git(dir, 'add', 'z.txt');
    git(dir, 'commit', '-q', '-m', 'chore: unrelated root');
    const stranger = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'switch', '-q', 'feat');
    git(
      dir,
      'commit',
      '-q',
      '--amend',
      '--no-edit',
      '--trailer',
      `Local-Proof: ${trailerFor(dir, { base: stranger })}`,
    );
    const result = check(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not an ancestor');
  });

  test('scope digest mismatch and missing trailer over real commits', () => {
    const dir = repo();
    feature(dir);
    expect(check(dir)).toMatchObject({ ok: false });
    git(
      dir,
      'commit',
      '-q',
      '--amend',
      '--no-edit',
      '--trailer',
      `Local-Proof: ${trailerFor(dir, { scope: 'e'.repeat(64) })}`,
    );
    const result = check(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not the scope CI computes');
  });
});

// ─── the scripts ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('task ci:prove refuses a dirty tree', () => {
  test('before running anything', () => {
    const dir = repo();
    feature(dir);
    writeFileSync(join(dir, 'untracked.txt'), 'x\n');
    const run = sh(dir, ['bash', LOCAL_PROOF], { FY_PROOF_BASE: 'rebuild/5.0-after' });
    expect(run.status).toBe(1);
    expect(run.err).toContain('the working tree has changes');
  });
});

describe('task pr:ready and pr:reviewing', () => {
  /** A clone whose origin has `rebuild/5.0-after` and a pull request head ref, and a fake `gh` that logs its edits. */
  const world = (withProof: boolean) => {
    const dir = repo();
    const origin = mkdtempSync(join(tmpdir(), 'fy-local-proof-origin-'));
    dirs.push(origin);
    git(origin, 'init', '-q', '--bare', '-b', 'rebuild/5.0-after');
    git(dir, 'remote', 'add', 'origin', origin);
    git(dir, 'push', '-q', 'origin', 'rebuild/5.0-after');
    feature(dir);
    if (withProof) git(dir, 'commit', '-q', '--amend', '--no-edit', '--trailer', `Local-Proof: ${trailerFor(dir)}`);
    const head = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
    // The author's checkout is elsewhere: the script must work from a clone that has never seen the head.
    const clone = mkdtempSync(join(tmpdir(), 'fy-local-proof-clone-'));
    dirs.push(clone);
    git(clone, 'clone', '-q', origin, '.');
    const bin = mkdtempSync(join(tmpdir(), 'fy-local-proof-bin-'));
    dirs.push(bin);
    const log = join(bin, 'gh.log');
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env bash\ncase "$1 $2" in\n  "pr view") printf '%s\\t%s\\t%s\\n' "${head}" rebuild/5.0-after OPEN ;;\n  "pr edit") echo "$*" >>"${log}" ;;\nesac\n`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const run = (verb: string, number: string) =>
      sh(clone, ['bash', PR_LABEL, verb, number], { PATH: `${bin}:${process.env.PATH ?? ''}` });
    return { run, log, head, tree: git(dir, 'rev-parse', 'HEAD^{tree}') };
  };

  test('ready without a proof prints the exact line and the command, and changes no label', () => {
    const w = world(false);
    const run = w.run('ready', '7');
    expect(run.status).toBe(1);
    expect(run.err).toContain(`no local proof for tree ${w.tree}: run task ci:prove and push`);
    expect(run.err).toContain('task ci:prove');
    expect(existsSync(w.log)).toBe(false);
  });

  test('ready with a proof removes reviewing and adds ready', () => {
    const w = world(true);
    const run = w.run('ready', '7');
    expect(run.status).toBe(0);
    expect(readFileSync(w.log, 'utf8').trim()).toBe('pr edit 7 --remove-label reviewing --add-label ready');
  });

  test('reviewing adds reviewing and removes ready', () => {
    const w = world(false);
    expect(w.run('reviewing', '7').status).toBe(0);
    expect(readFileSync(w.log, 'utf8').trim()).toBe('pr edit 7 --add-label reviewing --remove-label ready');
  });

  test('a missing or non-numeric number is refused', () => {
    const w = world(true);
    expect(w.run('ready', '').status).toBe(2);
    expect(w.run('ready', 'abc').status).toBe(2);
    expect(existsSync(w.log)).toBe(false);
  });
});
