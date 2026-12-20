/**
 * THE LOCAL PROOF: what `task ci:prove` records and what Ready CI's `local-proof` job checks (docs/standards/ci-cd/merge-train.md).
 *
 * The author proves a commit on their own machine (the hooks and the scoped unit set, as CI would scope it) and the proof
 * travels with the commit as ONE trailer:
 *
 *   Local-Proof: v1 tree=<tree> base=<merge-base sha> scope=<sha256 of the selected test list> hooks=pass unit=pass:<files>/<tests> by=<session> at=<UTC iso>
 *
 * The check is free (git only, no Nix, no API call) and answers one question about a head commit: is there a proof of
 * THIS tree? It reads the trailer from the head, or from the newest commit in `base..head` whose tree equals the head's
 * (the empty `chore(proof)` commit form, which keeps a pushed head's history), and requires
 *   1. `tree`  = the head's tree;
 *   2. `base`  is an ancestor of the current base;
 *   3. `scope` = the digest CI computes for this head (`scope.ts --list`, then sha256); an error or a mismatch fails.
 * Anything else, or any doubt, is the one failure line `no local proof for tree <T>: run task ci:prove and push`.
 *
 * It is accountability and a cost guard, NOT a security boundary: an agent can type a trailer by hand, and what a false
 * proof hides is caught by the Ready run or the train.
 *
 * The three-layer shape: `parseTrailer`, `formatTrailer`, `scopeDigest` and `checkProof` are pure; `readCandidates` and the
 * command line below them are the only things that touch git.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { git } from './changed-files.ts';

export const TRAILER_KEY = 'Local-Proof';
export const TRAILER_VERSION = 'v1';
/** The base every proof is made against; the one place a proof's base ref is spelled. */
export const PROOF_BASE_REF = 'origin/rebuild/5.0-after';

const hex = (min: number, max: number) => z.string().regex(new RegExp(`^[0-9a-f]{${min},${max}}$`), 'not a hex id');

/** The fields of the trailer. `tree` and `base` are git object names (sha-1 40 or sha-256 64); `scope` is a sha-256. */
export const proofSchema = z.object({
  version: z.literal(TRAILER_VERSION),
  tree: hex(40, 64),
  base: hex(40, 64),
  scope: hex(64, 64),
  hooks: z.literal('pass'),
  unit: z.string().regex(/^pass:\d+\/\d+$/, 'expected pass:<files>/<tests>'),
  by: z.string().min(1).regex(/^\S+$/, 'no spaces'),
  at: z.string().datetime(),
});
export type Proof = z.infer<typeof proofSchema>;

/** One commit as the check reads it. */
export interface Candidate {
  readonly sha: string;
  readonly tree: string;
  /** The full commit message. */
  readonly message: string;
}

export type Parsed = { readonly ok: true; readonly proof: Proof } | { readonly ok: false; readonly reason: string };

/**
 * The value of the LAST `Local-Proof:` line in the message's trailer block (its last paragraph), continuation lines
 * (indented, as `git interpret-trailers` folds a long value) joined by one space. `undefined` when there is none.
 */
export function trailerValue(message: string): string | undefined {
  const paragraphs = message
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map(paragraph => paragraph.trimEnd())
    .filter(paragraph => paragraph !== '');
  const block = paragraphs.length === 0 ? '' : (paragraphs[paragraphs.length - 1] as string);
  const values: string[] = [];
  let open = false;
  for (const line of block.split('\n')) {
    if (open && /^\s+\S/.test(line)) {
      values[values.length - 1] = `${values[values.length - 1]} ${line.trim()}`;
      continue;
    }
    open = line.startsWith(`${TRAILER_KEY}:`);
    if (open) values.push(line.slice(TRAILER_KEY.length + 1).trim());
  }
  return values[values.length - 1];
}

/** Parses a trailer value (`v1 tree=... base=...`) with zod; a refusal names the field. */
export function parseTrailer(value: string): Parsed {
  const [version, ...pairs] = value.trim().split(/\s+/);
  const fields: Record<string, string> = { version: version ?? '' };
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at <= 0) return { ok: false, reason: `"${pair}" is not key=value` };
    const key = pair.slice(0, at);
    if (key in fields) return { ok: false, reason: `${key} appears twice` };
    fields[key] = pair.slice(at + 1);
  }
  const parsed = proofSchema.strict().safeParse(fields);
  if (parsed.success) return { ok: true, proof: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, reason: `${issue?.path.join('.') || 'trailer'}: ${issue?.message ?? 'invalid'}` };
}

/** The trailer value for a proof (what `parseTrailer` reads back); the proof is checked by the schema first. */
export function formatTrailer(proof: Proof): string {
  const checked = proofSchema.parse(proof);
  return [
    checked.version,
    `tree=${checked.tree}`,
    `base=${checked.base}`,
    `scope=${checked.scope}`,
    `hooks=${checked.hooks}`,
    `unit=${checked.unit}`,
    `by=${checked.by}`,
    `at=${checked.at}`,
  ].join(' ');
}

/** sha256 of the selected test list: the files sorted, one per line, a newline after each. An empty list digests to the empty string's sha. */
export function scopeDigest(files: readonly string[]): string {
  const sorted = [...files].map(file => (file.startsWith('./') ? file.slice(2) : file)).sort();
  return createHash('sha256')
    .update(sorted.map(file => `${file}\n`).join(''))
    .digest('hex');
}

/** The one failure sentence. Exactly this text is what Ready CI prints and what `task pr:ready` repeats. */
/** `CheckInput.scope` when the scope digest is deliberately not compared. */
export const UNCHECKED = 'unchecked';

export const missingLine = (tree: string): string => `no local proof for tree ${tree}: run task ci:prove and push`;

export interface CheckInput {
  /** The head commit's tree. */
  readonly headTree: string;
  /** The head first, then the commits of `base..head`, newest first. */
  readonly candidates: readonly Candidate[];
  /** Whether a sha is an ancestor of (or is) the current base; false on any doubt. */
  readonly baseHas: (sha: string) => boolean;
  /**
   * The digest of the list CI would select for this head, or undefined when `scope.ts --list` could not be run, or
   * `'unchecked'` when only the trailer is judged (`task pr:ready`, which has no checkout of the head to list in).
   */
  readonly scope: string | undefined;
}

export type CheckResult =
  | { readonly ok: true; readonly proof: Proof; readonly from: string }
  | { readonly ok: false; readonly line: string; readonly reason: string };

/** Decides whether the head carries a proof of its own tree. Pure; every doubt is a failure. */
export function checkProof(input: CheckInput): CheckResult {
  const fail = (reason: string): CheckResult => ({ ok: false, line: missingLine(input.headTree), reason });
  let other: string | undefined;
  for (const candidate of input.candidates) {
    const value = trailerValue(candidate.message);
    if (value === undefined) continue;
    const parsed = parseTrailer(value);
    if (!parsed.ok) {
      other ??= `the trailer on ${candidate.sha.slice(0, 12)} is malformed (${parsed.reason})`;
      continue;
    }
    // A commit with another tree is no proof of this one; the trailer's own tree must say the head's as well.
    if (candidate.tree !== input.headTree || parsed.proof.tree !== input.headTree) {
      other ??= `the newest proof (${candidate.sha.slice(0, 12)}) is for tree ${parsed.proof.tree}, not ${input.headTree}`;
      continue;
    }
    if (!input.baseHas(parsed.proof.base))
      return fail(`the proof's base ${parsed.proof.base.slice(0, 12)} is not an ancestor of the current base`);
    if (input.scope === undefined) return fail('the scope list could not be computed (scope.ts --list failed)');
    if (input.scope !== UNCHECKED && parsed.proof.scope !== input.scope)
      return fail(
        `the proof's scope ${parsed.proof.scope.slice(0, 12)} is not the scope CI computes for this head (${input.scope.slice(0, 12)}): the changed files select other tests`,
      );
    return { ok: true, proof: parsed.proof, from: candidate.sha };
  }
  return fail(other ?? 'no commit on this branch carries a Local-Proof trailer');
}

// ─── reading git (the only impure part) ───────────────────────────────────────────────────────────────────────────

const RECORD = '\u001e';
const FIELD = '\u001f';

/** The head, then `base..head` newest first, as candidates. Undefined with the reason when git cannot say. */
export function readCandidates(
  root: string,
  baseRef: string,
  headRef: string,
): { readonly candidates: Candidate[] } | { readonly error: string } {
  const log = git(root, ['log', `--format=%H${FIELD}%T${FIELD}%B${RECORD}`, `${baseRef}..${headRef}`]);
  if (!log.ok) return { error: `git log ${baseRef}..${headRef} failed` };
  const candidates = log.out
    .split(RECORD)
    .map(record => record.replace(/^\n/, ''))
    .filter(record => record.trim() !== '')
    .map((record): Candidate => {
      const [sha = '', tree = '', ...message] = record.split(FIELD);
      return { sha, tree, message: message.join(FIELD) };
    });
  return { candidates };
}

/** `git rev-parse <ref>^{tree}`. */
export function treeOf(root: string, ref: string): string | undefined {
  const run = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]);
  return run.ok && run.out.trim() !== '' ? run.out.trim() : undefined;
}

/** Whether `sha` is a commit that `baseRef` contains. */
export const baseContains = (root: string, baseRef: string, sha: string): boolean =>
  git(root, ['merge-base', '--is-ancestor', sha, baseRef]).ok;

/** The digest of `scope.ts --list` run in `root`; undefined when it fails. */
export function currentScope(root: string, baseRef: string, headRef: string): string | undefined {
  const run = Bun.spawnSync(['bun', 'scripts/ci/scope.ts', '--list', '--base', baseRef, '--head', headRef], {
    cwd: root,
    stderr: 'inherit',
  });
  if (run.exitCode !== 0) return undefined;
  return scopeDigest(
    run.stdout
      .toString()
      .split('\n')
      .filter(line => line !== ''),
  );
}

/** Reads the repository and checks the head. The only function the command line and the tests of the whole path call. */
export function checkHead(root: string, baseRef: string, headRef: string, trailerOnly = false): CheckResult {
  const tree = treeOf(root, headRef);
  const refuse = (reason: string): CheckResult => ({ ok: false, line: missingLine(tree ?? headRef), reason });
  if (tree === undefined) return refuse(`${headRef} is not a commit here`);
  const read = readCandidates(root, baseRef, headRef);
  if ('error' in read) return refuse(read.error);
  // The head always leads, even when `base..head` is empty (a head the base already holds has nothing to prove).
  return checkProof({
    headTree: tree,
    candidates: read.candidates,
    baseHas: sha => baseContains(root, baseRef, sha),
    scope: trailerOnly ? UNCHECKED : currentScope(root, baseRef, headRef),
  });
}

// ─── the command line ─────────────────────────────────────────────────────────────────────────────────────────────

const flag = (args: readonly string[], name: string, fallback?: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};

if (import.meta.main) {
  const [command = 'check', ...args] = process.argv.slice(2);
  const root = process.cwd();
  const base = flag(args, '--base', PROOF_BASE_REF) as string;
  const head = flag(args, '--head', 'HEAD') as string;
  if (command === 'check') {
    const result = checkHead(root, base, head, args.includes('--trailer-only'));
    if (result.ok) {
      console.log(
        `local proof ok: tree ${result.proof.tree} on ${result.from.slice(0, 12)} (${result.proof.unit}, by ${result.proof.by})`,
      );
    } else {
      console.error(result.line);
      console.error(`  ${result.reason}`);
      process.exit(1);
    }
  } else if (command === 'trailer') {
    // `trailer --unit pass:<files>/<tests> --by <session>`: the value to record for the head as it is now.
    const tree = treeOf(root, head);
    const mergeBase = git(root, ['merge-base', base, head]);
    const scope = currentScope(root, base, head);
    if (tree === undefined || !mergeBase.ok || scope === undefined) {
      console.error('cannot build the trailer: the head, the merge-base or the scope list is unreadable');
      process.exit(1);
    }
    const proof = proofSchema.parse({
      version: TRAILER_VERSION,
      tree,
      base: mergeBase.out.trim(),
      scope,
      hooks: 'pass',
      unit: flag(args, '--unit'),
      by: flag(args, '--by'),
      at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
    console.log(formatTrailer(proof));
  } else if (command === 'digest') {
    // stdin: the test list. Prints its digest.
    console.log(scopeDigest((await Bun.stdin.text()).split('\n').filter(line => line !== '')));
  } else {
    console.error(
      'usage: local-proof-check.ts check|trailer|digest [--base <ref>] [--head <ref>] [--unit pass:F/T --by <id>]',
    );
    process.exit(2);
  }
}
