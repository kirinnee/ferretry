#!/usr/bin/env bun
/**
 * THE READY CHECK, side by side: ONE command (`./scripts/ci/ready.sh`) for what a lead used to run one part after the other
 * (preflight, then tsc, then both knips, then SIT where asked). Nothing is dropped and nothing is copied: every part is the script
 * it already was.
 *
 *   P1 preflight   `scripts/ci/preflight.ts` (static gates, counter gates, int and unit groups, ledgers, slow files), unchanged
 *   P2 tsc         every hook of `gate-hooks.ts alone`  (today: typecheck), through `scripts/ci/gate-hook.sh`, as CI runs it
 *   P3 knip        every hook of `gate-hooks.ts full`   (today: both knip runs), through the same `gate-hook.sh`
 *   P4 SIT         `scripts/ci/test.sh sit`, only when the diff touches packages/cli, a *.sit.test.* file or a compile script
 *                  (or FY_READY_SIT=1 asks for it), and the table says which file asked
 *
 * ORDER. P2 (tsc) starts FIRST, at t=0, when the server has room: typecheck.sh counts its slots once, from the load at its start, and
 * with the groups already running that load is our own (by default one slot, a wait behind any neighbour's typecheck; a server that sets
 * TYPECHECK_SLOTS=auto leaves the load out and gets up to six). P1 starts a moment later.
 * P3 starts beside P1 only while the 1-minute load average is below the cores, looked at again every 15 s; otherwise it starts when P1
 * ends, in any case (never worse than one after the other). A server with no room at t=0 starts tsc like P3. The table says
 * `waited N s: server full`. The tsc slot (a per-user lock, scripts/local/typecheck-lock.sh) stays with typecheck.sh: this script never
 * takes it, but it reads how long tsc waited for it (READY_VERBOSE=1 makes the hook print it) and says so apart from the work.
 * The old way (FY_READY_SERIAL=1) keeps the old order: preflight, tsc, knip, SIT, one after the other.
 *
 * VERDICT. One table (part, seconds, GREEN / RED / KILLED / NOT RUN / SKIPPED) and a last line `READY: GREEN` or `READY: RED (parts)`.
 * Exit 0 ONLY when every part that must run ran to its end and was green. A part with no result (never started, killed, crashed)
 * is red. A red part does not stop the others. A preflight that exits 0 without printing its READY line is red too.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { QUIET, QUIET_WAITS, groupsWords, readDiff } from './preflight.ts';
import { BUN_TEST_FILE, sitFiles } from './sit-halves.ts';

export type State = 'green' | 'red' | 'killed' | 'not-run' | 'skipped';

export interface Part {
  readonly id: string;
  readonly title: string;
  /** What starts it; absent for a part that is not asked this time (then `skipped` says why). */
  readonly command?: readonly string[];
  /** `first`: before everything, when the server has room (else like `beside`). `now`: starts at once. `beside`: starts beside the groups while the server has room, else after them. */
  readonly start: 'first' | 'now' | 'beside';
  /** The log tells how long the part waited for the typecheck slot (tsc). */
  readonly slotLog?: true;
  /** For a part that is not asked: the reason shown in the table. */
  readonly skipped?: string;
  /** A line the log must contain for a zero exit to count (the preflight's READY line). */
  readonly mustSay?: RegExp;
  /** A line the log must NOT contain for a zero exit to count (a hook the caller's `SKIP` turned off says "Skipped" and exits 0). */
  readonly mustNotSay?: RegExp;
  /** Added to the part's environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** Taken out of the part's environment (`CI`: typecheck.sh takes its one-at-a-time slot only when it is empty). */
  readonly dropEnv?: readonly string[];
  /** Why it runs (SIT: which file asked). */
  readonly note?: string;
  /** The part is NOT run: the quick gates passed it on this very head a few minutes ago (see `quickGatesReuse`). The table says so. */
  readonly reused?: true;
}

export interface Result {
  /** Undefined: the part left no result at all. */
  readonly code?: number;
  /** Set when the process ended by a signal. */
  readonly signal?: string;
  readonly seconds?: number;
  /** Seconds this part waited for room beside the groups, when a look found the server full. */
  readonly waited?: number;
  /** True when the log held the line the part must say. */
  readonly said?: boolean;
  /** True when the log held a line the part must not say. */
  readonly saidTooMuch?: boolean;
  /** How long a part with a typecheck slot waited for it, and whether it gave up waiting and checked anyway. */
  readonly slot?: SlotWait;
}

export interface SlotWait {
  readonly seconds: number;
  readonly anyway: boolean;
}

/** What a typecheck log says about its slot: `still held after N s; checking anyway` (the limit ran out) or `slot taken after N s`. */
export const slotWaitOf = (log: string): SlotWait | undefined => {
  const gaveUp = /still held after (\d+) s; checking anyway/u.exec(log);
  if (gaveUp?.[1] !== undefined) return { seconds: Number(gaveUp[1]), anyway: true };
  const got = /typecheck slot taken after (\d+) s/u.exec(log);
  return got?.[1] === undefined ? undefined : { seconds: Number(got[1]), anyway: false };
};

/** The file that makes the SIT lane run, or undefined: packages/cli, a SIT test, or a compile script. */
export const COMPILE_SCRIPTS = /^scripts\/release\/compile(\.sh|-executable\.ts)$/u;
/**
 * A SIT file is every file under a package's `/tests/sit/` folder that Bun takes as a test file, whatever its name. The rule has ONE owner,
 * `scripts/ci/sit-halves.ts` (`sitFiles`, `BUN_TEST_FILE`), which CI deals the SIT jobs from: this is the same test for ONE path, not a second rule.
 */
export const isSitFile = (file: string): boolean =>
  file.startsWith('packages/') && file.includes('/tests/sit/') && BUN_TEST_FILE.test(file);

/** A file under a package's `tests/support/`, which the tests of every tier import. */
const isSupportFile = (file: string): boolean => /^packages\/.*\/tests\/support\//u.test(file);

/**
 * The file that makes the SIT lane run, or undefined: packages/cli, a SIT test file, a compile script, or a changed support file that one of
 * the SIT files (`sit`: path -> text) imports (by its path below `tests/support/`, extension left off).
 */
export const sitReason = (
  changed: readonly string[],
  sit: ReadonlyMap<string, string> = new Map(),
): string | undefined =>
  changed.find(
    file =>
      /^packages\/cli\//u.test(file) ||
      isSitFile(file) ||
      COMPILE_SCRIPTS.test(file) ||
      (isSupportFile(file) &&
        [...sit.values()].some(text =>
          text.includes(file.replace(/^.*\/tests\//u, '').replace(/\.[cm]?[jt]sx?$/u, '')),
        )),
  );

/**
 * pre-commit's own line for a hook it did not run: the hook's name, dots, then `Skipped` at the end of the line (a hook the caller's `SKIP`
 * turned off, or one with no files). With `--verbose` a hook's OWN words are in the log too: they may say "Skipped" and are not that line.
 */
export const SKIPPED_LINE = /\.{3,}(?:\(no files to check\))?Skipped\s*$/mu;

/** A part that cannot be decided is RED, never skipped: it fails at once and says why. */
const broken = (id: string, title: string, why: string): Part => ({
  id,
  title,
  start: 'beside',
  command: ['bash', '-c', `echo "❌ ${why.replaceAll('"', "'")}"; exit 1`],
  note: why,
});

/** A part the quick gates already passed on this very head: it runs nothing, says so in its log, and the table names how old the proof is. */
const reusedPart = (id: string, title: string, minutesAgo: number): Part => {
  const words = `reused: quick gates, ${String(minutesAgo)} min ago, same head and tree`;
  return {
    id,
    title,
    // Runs nothing, so it starts at once: it must not wait in the queue that starts one part every look (that would hold SIT back).
    start: 'now',
    command: ['bash', '-c', `echo "✅ ${words}"`],
    mustSay: /✅ reused: quick gates/u,
    note: words,
    reused: true,
  };
};

const sameList = (a: readonly string[] | undefined, b: readonly string[]): boolean =>
  a !== undefined && a.length === b.length && a.every((id, i) => id === b[i]);

/** The hooks the quick gates ran for tsc and for knip: reuse is only for exactly these lists; a hook list that changed is run as today. */
export const QUICK_ALONE: readonly string[] = ['typecheck'];
export const QUICK_FULL: readonly string[] = ['a-deadcode', 'a-deadcode-production'];

/** How old a quick-gates proof may be. */
export const QUICK_MAX_AGE_S = 15 * 60;

export type Reuse =
  | { readonly reuse: true; readonly minutesAgo: number }
  | { readonly reuse: false; readonly why: string };

/**
 * Whether tsc and both knips need not run again: rami's `quick_gates` (speed/rounds/quick-gates.sh) writes ONE line into the checkout's own
 * git dir when typecheck, a-deadcode and a-deadcode-production all passed on a head with nothing changed or untracked:
 * `<head sha> <tree sha> <epoch s> typecheck,a-deadcode,a-deadcode-production bun.lock=<sha256> hooks=<sha256 of .pre-commit-config.yaml>`.
 * It is deleted at the start of every quick-gates run, so a red run leaves none. The answer is yes only when EVERY one of these holds (read NOW):
 * the file has exactly that one line; its head is HEAD and its tree is HEAD's tree; the tree is clean now; it is not older than 15 minutes
 * and not from the future; bun.lock and the hook config hash the same as then (and exist); the old way (`FY_READY_SERIAL=1`) is not asked
 * and `FY_READY_REUSE` is not `0`. Any doubt is "no", with the reason: the parts then run as before.
 */
export const quickGatesReuse = (input: {
  readonly file: string | undefined;
  readonly head: string;
  readonly tree: string;
  readonly clean: boolean;
  readonly lockSum: string | undefined;
  readonly cfgSum: string | undefined;
  readonly nowS: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Reuse => {
  const no = (why: string): Reuse => ({ reuse: false, why });
  if (input.env.FY_READY_REUSE === '0') return no('FY_READY_REUSE=0');
  if (input.env.FY_READY_SERIAL === '1') return no('FY_READY_SERIAL=1 is the old way: every part runs');
  if (input.file === undefined) return no('no quick-gates proof file');
  const lines = input.file.split('\n').filter(line => line !== '');
  if (lines.length !== 1) return no('the proof file is not one line');
  const match =
    /^([0-9a-f]{40}) ([0-9a-f]{40}) (\d+) typecheck,a-deadcode,a-deadcode-production bun\.lock=([0-9a-f]{64}) hooks=([0-9a-f]{64})$/u.exec(
      lines[0] ?? '',
    );
  if (match === null) return no("the proof line is not the quick gates' own");
  const [, head, tree, epoch, lock, cfg] = match;
  if (head !== input.head) return no('the proof is for another head');
  if (tree !== input.tree) return no('the proof is for another tree');
  if (!input.clean) return no('the tree has changes or untracked files now');
  const age = input.nowS - Number(epoch);
  if (age < 0 || age >= QUICK_MAX_AGE_S)
    return no(`the proof is ${String(Math.round(age / 60))} min old (or from the future)`);
  if (input.lockSum === undefined || input.lockSum !== lock) return no('bun.lock changed since');
  if (input.cfgSum === undefined || input.cfgSum !== cfg) return no('the hook config changed since');
  return { reuse: true, minutesAgo: Math.floor(age / 60) };
};

/** The package a file belongs to (`packages/core/<id>`, `packages/plugins/<id>`, or `packages/<name>`), when it is under packages. */
export const packageOf = (file: string): string | undefined =>
  /^(packages\/(?:core|plugins)\/[^/]+|packages\/[^/]+)\//u.exec(file)?.[1];

/**
 * For a "green only alone" line of the preflight: is a test of it in a file this change touches, or in a package it touches? Those are the cases
 * this mark can SEE where "load, not the change" may be wrong (a race or a tight limit the change brought in shows only under load), so the table
 * says "in your change, look at it". It does not see a change in a package the test only USES, nor one under scripts/: no mark there is not proof
 * that it was load. A diff that could not be read says so, so that nobody reads the missing mark as "not yours".
 */
export const UNREADABLE_DIFF = 'the diff could not be read: look at it yourself';
export const lookAtIt = (line: string, changed: readonly string[] | undefined): string | undefined => {
  if (changed === undefined) return UNREADABLE_DIFF;
  const files = [...line.matchAll(/(\S+) › /gu)].map(match => match[1] ?? '');
  const touched = new Set(changed.map(packageOf).filter((p): p is string => p !== undefined));
  if (files.some(file => changed.includes(file))) return 'in your change (this file changed), look at it';
  if (files.some(file => touched.has(packageOf(file) ?? '\0'))) return 'in a package your change touches, look at it';
  return undefined;
};

/** The parts of one run, from the hooks CI keeps in `gate-hooks.ts` (`alone`, `full`) and the changed files. A list or a diff that could not be read is `undefined`. */
export const planParts = (input: {
  readonly alone: readonly string[] | undefined;
  readonly full: readonly string[] | undefined;
  readonly changed: readonly string[] | undefined;
  readonly forceSit: boolean;
  /** The SIT files of the checkout (path -> text): only read to tell whether a changed support file is imported by one of them. */
  readonly sitSources?: ReadonlyMap<string, string>;
  readonly preflightArgs: readonly string[];
  /** The host's compile target for the SIT binary (`COMPILE_TARGETS`), when a compile script changed. */
  readonly compileTarget?: string;
  /** The quick gates' proof, when `quickGatesReuse` accepted it: tsc and knip are then not run again (and the table says how old it is). */
  readonly reuse?: { readonly minutesAgo: number };
}): readonly Part[] => {
  /** Every hook of a list through CI's own runner; one red hook does not stop the next, and the part is red if any was. */
  const chain = (ids: readonly string[]): readonly string[] => [
    'bash',
    '-c',
    'fail=0; for id in "$@"; do ./scripts/ci/gate-hook.sh "$id" || fail=1; done; exit "$fail"',
    'ready',
    ...ids,
  ];
  const hookPart = (id: string, name: string, list: readonly string[] | undefined, own: Partial<Part> = {}): Part =>
    input.reuse !== undefined && sameList(list, id === 'tsc' ? QUICK_ALONE : QUICK_FULL)
      ? reusedPart(id, `${name} (${(list ?? []).join(', ')})`, input.reuse.minutesAgo)
      : list === undefined || list.length === 0
        ? broken(
            id,
            name,
            `the hook list for ${name} could not be read or is empty (bun scripts/ci/gate-hooks.ts): it cannot be judged`,
          )
        : {
            id,
            title: `${name} (${list.join(', ')})`,
            start: 'beside',
            command: chain(list),
            mustNotSay: SKIPPED_LINE,
            env: { SKIP: '', READY_VERBOSE: '1' },
            dropEnv: ['CI', 'PRE_COMMIT_COLOR'],
            ...own,
          };
  const reason = input.forceSit
    ? 'FY_READY_SIT=1'
    : input.changed === undefined
      ? undefined
      : sitReason(input.changed, input.sitSources);
  // SIT is compiled first whenever it runs, as CI's SIT leg is (it needs the compile job's binaries): no SIT file is run "softer" for lack of one.
  const compile = reason !== undefined;
  const sit: Part =
    input.changed === undefined && !input.forceSit
      ? broken('sit', 'SIT', 'the diff could not be read, so it is not known whether SIT is asked')
      : reason === undefined
        ? {
            id: 'sit',
            title: 'SIT',
            start: 'beside',
            skipped:
              'not asked: no packages/cli, tests/sit file, support file a SIT file imports, or compile script in the diff',
          }
        : {
            id: 'sit',
            title: compile ? 'SIT (compiled first)' : 'SIT',
            start: 'beside',
            command: compile
              ? [
                  'bash',
                  '-c',
                  `COMPILE_TARGETS=${input.compileTarget ?? 'linux-x64-baseline'} ./scripts/release/compile.sh && ./scripts/ci/test.sh sit`,
                ]
              : ['./scripts/ci/test.sh', 'sit'],
            note: `asked by ${reason}`,
            // Without CI: with CI=true two SIT files demand a compiled daemon in dist/bin. The pinned Codex is still required.
            env: { SKIP: '', CODEX_SIT_REQUIRED: '1' },
            dropEnv: ['CI'],
          };
  return [
    {
      id: 'preflight',
      title: 'preflight (static gates, groups, ledgers)',
      start: 'now',
      command: ['bun', 'scripts/ci/preflight.ts', ...input.preflightArgs],
      mustSay: /✅ READY/u,
      env: { SKIP: '' },
    },
    hookPart('tsc', 'tsc', input.alone, { start: 'first', slotLog: true }),
    hookPart('knip', 'knip', input.full),
    sit,
  ];
};

/** The state of one part from what it left behind. A part that must run and left nothing is NOT RUN, and that is red. */
export const stateOf = (part: Part, result: Result | undefined): State => {
  if (part.command === undefined) return 'skipped';
  if (result === undefined || result.code === undefined) return result?.signal === undefined ? 'not-run' : 'killed';
  if (result.signal !== undefined) return 'killed';
  if (result.code !== 0) return 'red';
  if (part.mustSay !== undefined && result.said !== true) return 'red';
  if (result.saidTooMuch === true) return 'red';
  return 'green';
};

const LABEL: Record<State, string> = {
  green: 'GREEN',
  red: 'RED',
  killed: 'KILLED',
  'not-run': 'NOT RUN',
  skipped: 'SKIPPED',
};

export interface Verdict {
  readonly ok: boolean;
  readonly table: string;
  readonly last: string;
  readonly red: readonly string[];
}

export const judge = (parts: readonly Part[], results: ReadonlyMap<string, Result>): Verdict => {
  const rows = parts.map(part => {
    const result = results.get(part.id);
    const state = stateOf(part, result);
    const extra = [
      part.note,
      state === 'skipped' ? part.skipped : undefined,
      result?.waited !== undefined ? `waited ${String(result.waited)} s: server full` : undefined,
      result?.slot === undefined
        ? undefined
        : result.slot.anyway
          ? `waited ${String(result.slot.seconds)} s, checked anyway`
          : `waited ${String(result.slot.seconds)} s for the typecheck slot, worked ${String(Math.max(0, (result.seconds ?? 0) - result.slot.seconds))} s`,
      state === 'red' && result?.code === 0 && result.saidTooMuch === true
        ? 'exit 0 but its log says Skipped: a hook was turned off'
        : undefined,
      state === 'red' && result?.code === 0 && result.saidTooMuch !== true
        ? 'exit 0 but its READY line is missing'
        : undefined,
      state === 'red' && result?.code !== undefined && result.code !== 0 ? `exit ${String(result.code)}` : undefined,
      state === 'killed' ? `signal ${result?.signal ?? '?'}` : undefined,
    ].filter(Boolean);
    return { part, state, seconds: result?.seconds, extra: extra.join('; ') };
  });
  const wide = Math.max(...rows.map(row => row.part.title.length));
  const table = rows
    .map(
      row =>
        `${row.state === 'green' ? '✅' : row.state === 'skipped' ? '➖' : '❌'} ${row.part.title.padEnd(wide)}  ${(row.seconds === undefined ? '-' : `${String(row.seconds)} s`).padStart(7)}  ${LABEL[row.state].padEnd(7)}${row.extra === '' ? '' : `  ${row.extra}`}`,
    )
    .join('\n');
  const red = rows.filter(row => row.state !== 'green' && row.state !== 'skipped').map(row => row.part.id);
  return {
    ok: red.length === 0,
    table,
    last: red.length === 0 ? 'READY: GREEN' : `READY: RED (${red.join(', ')})`,
    red,
  };
};

/** The groups the preflight found red beside others and green when run again alone (its `⚠️  N group(s) were red beside others and GREEN alone` block). */
export const greenAloneOf = (log: string): readonly string[] => {
  const lines = log.split('\n');
  const at = lines.findIndex(line => /group\(s\) were red beside others and GREEN alone/u.test(line));
  if (at < 0) return [];
  const list: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('   - ')) break;
    list.push(line.slice(5));
  }
  return list;
};

/** The lines a green preflight lists after "NOT everything in this diff is judged". */
export const notJudgedOf = (log: string): readonly string[] => {
  const lines = log.split('\n');
  const at = lines.findIndex(line => line.includes('NOT everything in this diff is judged'));
  if (at < 0) return [];
  const list: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('   - ')) break;
    list.push(line.slice(5));
  }
  return list;
};

/**
 * The lines of the slow-file gate that name a test file over 30 s: `<file> takes N s, over the 30 s a test file may take: ...` (a file with no row) and
 * `<file> grew to N s; <table> lets it take M s at most, ...` (a file with a row that grew past its cap). Both are a red of that gate.
 */
export const slowFilesOf = (log: string): readonly string[] => [
  ...new Set(
    log
      .split('\n')
      .filter(line =>
        /takes \d+ s, over the \d+ s a test file may take|grew to \d+ s; .* lets it take \d+ s at most/u.test(line),
      )
      .map(line => line.trim()),
  ),
];

/** MemAvailable of /proc/meminfo in GB; undefined where there is none (macOS). */
export const freeGbOf = (meminfo: string): number | undefined => {
  const kb = /^MemAvailable:\s+(\d+) kB/mu.exec(meminfo)?.[1];
  return kb === undefined ? undefined : Number(kb) / 1024 / 1024;
};

/** Whether a part that may start beside the groups can start now: the 1-minute load is below the cores. */
export const hasRoom = (load1: number, cores: number): boolean => load1 < cores;

const tail = (file: string, lines: number): string => {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
};

/** One command; `undefined` when it fails, so a failure is never read as an empty answer. */
const sh = (args: readonly string[]): string | undefined => {
  const run = Bun.spawnSync([...args], { stdout: 'pipe', stderr: 'pipe' });
  return run.exitCode === 0 ? run.stdout.toString() : undefined;
};

/**
 * The files this diff changes, for the SIT decision: the preflight's own `readDiff` over the base it reads, fetched the way it fetches
 * (a named FY_PREFLIGHT_BASE is used as given; otherwise origin/rebuild/5.0-after is refreshed). `undefined` when the diff cannot be read:
 * SIT is then a red part, never "not asked".
 */
const changedFiles = (): readonly string[] | undefined => {
  const named = process.env.FY_PREFLIGHT_BASE;
  const base = named ?? 'origin/rebuild/5.0-after';
  if (named === undefined) sh(['git', 'fetch', '--quiet', 'origin', 'rebuild/5.0-after']);
  else if (sh(['git', 'rev-parse', '--verify', '--quiet', `${base}^{commit}`]) === undefined)
    sh(['git', 'fetch', '--quiet', 'origin']);
  const diff = readDiff(base);
  return diff.ok ? [...diff.changed, ...diff.deleted] : undefined;
};

/** The text of every SIT file of this checkout, read only when a changed file under tests/support might be imported by one. */
const sitSources = (): ReadonlyMap<string, string> => {
  const texts = new Map<string, string>();
  for (const file of sitFiles('.')) {
    try {
      texts.set(file, readFileSync(file, 'utf8'));
    } catch {
      // a listed file that cannot be read cannot import anything; the SIT lane itself still runs if the file itself changed
    }
  }
  return texts;
};

/** The hooks of one of `gate-hooks.ts`'s lists; `undefined` when the script failed (never an empty list that reads as "nothing to run"). */
const listOf = (mode: 'alone' | 'full'): readonly string[] | undefined =>
  sh(['bun', 'scripts/ci/gate-hooks.ts', mode])?.split('\n').filter(Boolean);

/** The host's compile target name for `COMPILE_TARGETS` (the SIT binary). */
const compileTarget = (): string => {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64-baseline';
  return `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${arch}`;
};

export interface RunOptions {
  /** Where this run's own log folder is made (a fresh `ready-XXXXXX` inside it). */
  readonly root: string;
  readonly cores: number;
  /** The 1-minute load average, read at every look. */
  readonly load: () => number;
  /** How long between two looks. */
  readonly lookMs: number;
  readonly log: (line: string) => void;
  /** The old way, for the comparison only: each part waits for the one before it (preflight, then tsc, then knip, then SIT). */
  readonly serial?: boolean;
  /** The free memory of the machine in GB, read at every look; the run says the least it saw. */
  readonly freeGb?: () => number | undefined;
  /** How long the first part runs alone before the preflight starts (tsc counts its typecheck slots in that time). */
  readonly firstGapMs?: number;
}

export interface Run {
  readonly dir: string;
  readonly verdict: Verdict;
  readonly loadMax: number;
  /**
   * The least free memory (GB) SEEN during the run, when the options could read it: the whole server's MemAvailable, looked at once at the start,
   * every `lookMs` (15 s) while parts run and once at the end. A dip between two looks is not seen, and it is not one process's peak.
   */
  readonly memMinGb?: number;
  /** The test files over 30 s the preflight's slow-file gate named (its `takes N s, over the 30 s` lines). */
  readonly slowFiles: readonly string[];
  readonly seconds: number;
  /** What a green preflight said it did NOT judge (its `   - ` lines): READY says how many. */
  readonly notJudged: readonly string[];
  /** Groups red beside others and green alone: what load did, said at the end so that nobody reads it as a clean run. */
  readonly greenAlone: readonly string[];
  /** The tests SIT skipped, by name (`(skip)` lines of its log). */
  readonly sitSkipped: readonly string[];
}

/** Runs the parts side by side and judges them. Never throws for a part: a part that cannot start or dies is a red row. */
export const runParts = async (parts: readonly Part[], options: RunOptions): Promise<Run> => {
  const started = Date.now();
  mkdirSync(options.root, { recursive: true });
  // Its own log folder, named by this run: two checks on one machine share no path.
  const dir = mkdtempSync(join(options.root, 'ready-'));
  options.log(
    `🛫 ready: ${parts
      .filter(p => p.command !== undefined)
      .map(p => p.id)
      .join(' | ')} ${options.serial === true ? 'one after the other' : 'side by side'}; logs in ${dir}`,
  );
  for (const part of parts) if (part.command === undefined) options.log(`➖ ${part.id}: ${part.skipped ?? ''}`);

  const results = new Map<string, Result>();
  /** Parts that could not even start: they leave no result, and count as ended for the preflight that waits to be alone. */
  const notStarted = new Set<string>();
  const running = new Map<string, Promise<void>>();
  let loadMax = 0;
  let memMin: number | undefined;
  /** The load and the least free memory, read at every look (and once at the start and the end). */
  const sample = (): void => {
    loadMax = Math.max(loadMax, options.load());
    const free = options.freeGb?.();
    if (free !== undefined) memMin = memMin === undefined ? free : Math.min(memMin, free);
  };
  const launch = (part: Part, waited: number | undefined): void => {
    if (part.command === undefined) return;
    const log = join(dir, `${part.id}.log`);
    const fd = openSync(log, 'w');
    const at = Date.now();
    options.log(`▶️  ${part.id} starts${waited === undefined ? '' : ` (after ${String(waited)} s: server full)`}`);
    let child: ReturnType<typeof Bun.spawn>;
    try {
      const env: Record<string, string | undefined> = {
        ...process.env,
        FY_CI_SETUP_DONE: '1',
        CI: 'true',
        // Where the preflight and this run talk about the one thing they must agree on: when a red group may be run again ALONE (see below).
        ...(options.serial === true ? {} : { FY_READY_QUIET_DIR: dir }),
        ...part.env,
      };
      for (const name of part.dropEnv ?? []) delete env[name];
      // The old way has nothing beside the preflight: even a variable this process itself inherited (a check run inside a check, a test of this
      // file inside the preflight of another) must not tell it to wait for a quiet that no one writes.
      if (options.serial === true) delete env.FY_READY_QUIET_DIR;
      child = Bun.spawn([...part.command], {
        env,
        stdout: fd,
        stderr: fd,
      });
    } catch (error) {
      // A part that cannot even start leaves no result: the table says NOT RUN and the run is red.
      closeSync(fd);
      options.log(`❌ ${part.id} could not start: ${error instanceof Error ? error.message : String(error)}`);
      notStarted.add(part.id);
      return;
    }
    running.set(
      part.id,
      child.exited.then(code => {
        closeSync(fd);
        const signal = child.signalCode ?? undefined;
        const seconds = Math.round((Date.now() - at) / 1000);
        results.set(part.id, {
          code,
          ...(signal === undefined || signal === null ? {} : { signal: String(signal) }),
          seconds,
          ...(waited === undefined ? {} : { waited }),
          said: part.mustSay === undefined ? true : part.mustSay.test(readFileSync(log, 'utf8')),
          saidTooMuch: part.mustNotSay === undefined ? false : part.mustNotSay.test(readFileSync(log, 'utf8')),
          ...(part.slotLog === true && slotWaitOf(readFileSync(log, 'utf8')) !== undefined
            ? { slot: slotWaitOf(readFileSync(log, 'utf8')) as SlotWait }
            : {}),
        });
        options.log(
          `${code === 0 && (signal === undefined || signal === null) ? '✅' : '❌'} ${part.id} ended in ${String(seconds)} s`,
        );
      }),
    );
  };

  const finish = (): Run => {
    const verdict = judge(parts, results);
    for (const id of verdict.red)
      options.log(
        `\n──── ${id}: the end of its log (${join(dir, `${id}.log`)}${results.has(id) ? '' : ', never ran'})\n${tail(join(dir, `${id}.log`), id === 'preflight' ? 160 : 60)}`,
      );
    const seconds = Math.round((Date.now() - started) / 1000);
    writeFileSync(join(dir, 'verdict.txt'), `${verdict.last}\n`);
    const logOf = (id: string): string => {
      try {
        return readFileSync(join(dir, `${id}.log`), 'utf8');
      } catch {
        return '';
      }
    };
    return {
      dir,
      verdict,
      loadMax,
      ...(memMin === undefined ? {} : { memMinGb: memMin }),
      slowFiles: results.has('preflight') ? slowFilesOf(logOf('preflight')) : [],
      seconds,
      notJudged: results.has('preflight') ? notJudgedOf(logOf('preflight')) : [],
      greenAlone: results.has('preflight') ? greenAloneOf(logOf('preflight')) : [],
      sitSkipped: results.has('sit')
        ? logOf('sit')
            .split('\n')
            .filter(line => line.startsWith('(skip)'))
        : [],
    };
  };

  const first = parts.find(part => part.start === 'now' && part.reused !== true);
  if (options.serial === true) {
    // One after the other, in the order of the table: the way the check was run before this script. The maximum load is read here too.
    const sampler = setInterval(sample, options.lookMs);
    sample();
    try {
      for (const part of parts) {
        launch(part, undefined);
        await running.get(part.id);
      }
    } finally {
      clearInterval(sampler);
    }
    return finish();
  }
  const t0 = Date.now();
  // A part that leads (tsc) starts BEFORE the others when the server has room, so that its slot count sees the neighbours' load only.
  const lead = parts.filter(part => part.start === 'first' && part.command !== undefined);
  sample();
  const early = hasRoom(options.load(), options.cores) ? lead : [];
  for (const part of early) launch(part, undefined);
  // A reused part runs nothing: it starts at once, whatever the load, and holds nothing back.
  for (const part of parts) if (part.reused === true && part.command !== undefined) launch(part, undefined);
  if (early.length > 0 && first !== undefined) await Bun.sleep(options.firstGapMs ?? 3000);
  if (first !== undefined) launch(first, undefined);
  let sawFull = false;
  let lastLook = 0;
  // The others start beside the groups while the server has room (looked at at every look, one start per look, since a start changes
  // the load), and in any case the moment the groups end.
  const waiting = parts.filter(
    part =>
      (part.start === 'beside' || (part.start === 'first' && !early.includes(part))) && part.command !== undefined,
  );
  // A RED GROUP IS RUN AGAIN ALONE (scripts/ci/rerun-alone.ts), and "alone" means nothing else of this check runs beside it. The preflight writes
  // QUIET_WAITS when it has such a group; from then on the parts that were waiting for room start at once (the preflight is idle, so the room is
  // there), and QUIET is written when every other part has ended. A check with no red group never writes either file, so it adds no second.
  const quietWaits = join(dir, QUIET_WAITS);
  const quiet = join(dir, QUIET);
  const watcher = setInterval(() => {
    if (!existsSync(quietWaits) || existsSync(quiet)) return;
    const others = parts.filter(part => part.command !== undefined && part.id !== first?.id);
    // A part that could not even start is as ended as one that ran to its end: waiting for it would hold the preflight for its whole limit.
    if (waiting.length === 0 && others.every(part => results.has(part.id) || notStarted.has(part.id)))
      writeFileSync(quiet, '');
  }, 500);
  while (waiting.length > 0) {
    const load = options.load();
    sample();
    const groups = first === undefined ? undefined : running.get(first.id);
    const groupsDone =
      first === undefined || groups === undefined || results.has(first.id) || existsSync(join(dir, QUIET_WAITS));
    const waited = sawFull ? Math.round((Date.now() - t0) / 1000) : undefined;
    const lookNow = Date.now() - lastLook >= options.lookMs;
    if (groupsDone) for (const part of waiting.splice(0)) launch(part, waited);
    else if (lookNow) {
      lastLook = Date.now();
      if (hasRoom(load, options.cores)) {
        const next = waiting.shift();
        if (next !== undefined) launch(next, waited);
      } else sawFull = true;
    }
    // A short wait, so that the preflight's "I need to be alone" is answered in a second; the looks themselves stay every `lookMs`.
    if (waiting.length > 0) await Promise.race([Bun.sleep(Math.min(options.lookMs, 1000)), groups ?? Bun.sleep(1000)]);
  }
  const sampler = setInterval(sample, options.lookMs);
  try {
    await Promise.all(running.values());
  } finally {
    clearInterval(sampler);
    clearInterval(watcher);
  }
  return finish();
};

/** The sha-256 of a file's bytes, `undefined` when it cannot be read. */
const sumOf = (file: string): string | undefined => {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
};

/** Reads what `quickGatesReuse` needs from the checkout it runs in (the working directory), NOW; every read that fails is "no". */
export const reuseNow = (env: Readonly<Record<string, string | undefined>> = process.env): Reuse => {
  const head = sh(['git', 'rev-parse', 'HEAD'])?.trim();
  const tree = sh(['git', 'rev-parse', 'HEAD^{tree}'])?.trim();
  const gitDir = sh(['git', 'rev-parse', '--absolute-git-dir'])?.trim();
  // --untracked-files=all: a repository whose config says status.showUntrackedFiles=no must not hide a new file.
  const status = sh(['git', 'status', '--porcelain', '--untracked-files=all']);
  if (head === undefined || tree === undefined || gitDir === undefined || status === undefined)
    return { reuse: false, why: 'git could not be read' };
  let file: string | undefined;
  try {
    file = readFileSync(join(gitDir, 'quick-gates-green'), 'utf8');
  } catch {
    file = undefined;
  }
  return quickGatesReuse({
    file,
    head,
    tree,
    clean: status.trim() === '',
    lockSum: sumOf('bun.lock'),
    cfgSum: sumOf('.pre-commit-config.yaml'),
    nowS: Math.floor(Date.now() / 1000),
    env,
  });
};

const main = async (): Promise<number> => {
  const changed = changedFiles();
  const reuse = reuseNow();
  if (!reuse.reuse && reuse.why !== 'no quick-gates proof file') console.log(`quick gates not reused: ${reuse.why}`);
  const parts = planParts({
    alone: listOf('alone'),
    full: listOf('full'),
    changed,
    ...(reuse.reuse ? { reuse: { minutesAgo: reuse.minutesAgo } } : {}),
    sitSources: sitSources(),
    forceSit: process.env.FY_READY_SIT === '1',
    preflightArgs: process.argv.slice(2),
    compileTarget: compileTarget(),
  });
  const cores = cpus().length;
  const run = await runParts(parts, {
    root: process.env.FY_READY_DIR ?? tmpdir(),
    cores,
    load: () => loadavg()[0] ?? 0,
    lookMs: 15_000,
    freeGb: () => {
      try {
        return freeGbOf(readFileSync('/proc/meminfo', 'utf8'));
      } catch {
        return undefined;
      }
    },
    log: line => console.log(line),
    serial: process.env.FY_READY_SERIAL === '1',
  });
  console.log(`\n${run.verdict.table}`);
  if (run.sitSkipped.length > 0)
    console.log(
      `SIT skipped ${String(run.sitSkipped.length)} test(s):\n${run.sitSkipped
        .slice(0, 30)
        .map(line => `   ${line}`)
        .join('\n')}`,
    );
  if (run.greenAlone.length > 0)
    console.log(
      `Red beside others, GREEN when run again alone (load, not the change; both results are in the preflight log):\n${run.greenAlone
        .map(line => {
          const look = lookAtIt(line, changed);
          return `   - ${line}${look === undefined ? '' : `  <-- ${look}`}`;
        })
        .join('\n')}`,
    );
  if (run.notJudged.length > 0)
    console.log(`NOT judged here (the preflight's own list):\n${run.notJudged.map(line => `   - ${line}`).join('\n')}`);
  console.log(
    `load: 1-minute maximum ${run.loadMax.toFixed(1)} on ${String(cores)} cores; least free memory ${run.memMinGb === undefined ? 'unknown' : `${run.memMinGb.toFixed(1)} GB`}; slow-file gate reds ${String(run.slowFiles.length)}; whole run ${String(run.seconds)} s; ${groupsWords(process.env)}; logs ${run.dir}`,
  );
  for (const line of run.slowFiles) console.log(`   slow file: ${line}`);
  const look = run.greenAlone.filter(line => lookAtIt(line, changed) !== undefined).length;
  const reused = parts.filter(part => part.reused === true).map(part => part.id);
  console.log(
    run.verdict.ok && (run.notJudged.length > 0 || run.greenAlone.length > 0 || reused.length > 0)
      ? `${run.verdict.last} (${[
          run.notJudged.length > 0 ? `${String(run.notJudged.length)} not judged` : '',
          run.greenAlone.length > 0 ? `${String(run.greenAlone.length)} group(s) green only alone` : '',
          look > 0 ? `${String(look)} of them to look at (in your change, or the diff could not be read)` : '',
          reused.length > 0 ? `${reused.join(' + ')} reused from the quick gates` : '',
        ]
          .filter(word => word !== '')
          .join(', ')})`
      : run.verdict.last,
  );
  return run.verdict.ok ? 0 : 1;
};

if (import.meta.main) process.exit(await main());
