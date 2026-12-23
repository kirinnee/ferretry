import { readFileSync } from 'node:fs';

// Discover hooks from the generated configuration rather than maintaining a second hook inventory.
export interface ConfiguredHook {
  readonly id: string;
  readonly stages?: readonly string[];
  readonly entry?: string;
}

/** The hooks of the generated `.pre-commit-config.yaml`, in file order. */
export const readHooks = (file = '.pre-commit-config.yaml'): ConfiguredHook[] =>
  (Bun.YAML.parse(readFileSync(file, 'utf8')) as { repos: { hooks: ConfiguredHook[] }[] }).repos.flatMap(
    repo => repo.hooks,
  );

/** The script a hook runs, for a report: the `scripts/` or `nix/` path in its entry, else the tool it calls, else the entry itself. */
export const scriptOf = (entry: string | undefined): string => {
  const text = (entry ?? '').trim();
  const path =
    /(?<![\w/.-])(?:scripts|nix)\/[^\s"']+/u.exec(text)?.[0] ?? /node_modules\/\.bin\/[^\s"']+/u.exec(text)?.[0];
  return path ?? text.split(/\s+/u)[0]?.replace(/^.*\//u, '') ?? '(unknown)';
};

// THE HOOKS THAT RUN ALONE. `tsc` over this workspace peaks at 10-11 GB cold (3-6 GB incremental), and beside the Nix build and four other hooks
// on an 8x16 it was OOM-killed twice (train 16 and 17: "Killed", exit 137). It is its own Static part, run after the pool by itself.
const alone = new Set(['typecheck']);
const deferred = new Set(['a-deadcode', 'a-deadcode-production']);

/**
 * THE HOOKS THE PREFLIGHT AND THE STATIC POOL DO NOT RUN, each with the reason, in ONE place. The preflight runs exactly `quick` (the
 * list CI's Static pool runs), so a hook that `quick` does not print is named here or the config is refused: a new hook can never be
 * silently left out. A reason for a hook `quick` runs, or for a hook the config no longer has, is refused too.
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  'a-deadcode':
    'knip over the whole workspace: the READY job runs it beside the preflight (CI runs it after the pool, the `full` list)',
  'a-deadcode-production':
    'knip --config knip.production.ts: the READY job runs it beside the preflight (CI runs it after the pool, the `full` list)',
  typecheck: 'tsc peaks at 10-11 GB and runs alone: the READY job runs it beside the preflight (the `alone` list)',
  treefmt:
    'the formatter rewrites files, so CI runs it as its own part (`quick-part.sh format`, on a copy of the tree); the preflight runs that same part beside the pool (12 s measured on a test server)',
  'a-commit-msg': 'judges one commit message, at commit time: there is no tree to check',
  'a-pre-push-fresh': 'judges a push, at push time: it needs the refs being pushed',
  'a-no-home-content-msg':
    'judges one commit message, at commit time: there is no tree to check (the same guard runs over every pushed message in a-no-home-content-push)',
  'a-no-home-content-push':
    'judges the commits a push sends, at push time: it needs the refs being pushed (its commit-time twin, a-no-home-content, runs in the gates and finds nothing on a machine without such files)',
};

const runsInPreCommit = (hook: ConfiguredHook): boolean =>
  hook.stages === undefined || hook.stages.includes('pre-commit');

export interface HookLists {
  readonly quick: readonly string[];
  readonly full: readonly string[];
  readonly alone: readonly string[];
  /** Hooks the pool does not run, with the reason. */
  readonly leftOut: readonly { readonly id: string; readonly reason: string }[];
  /** Why the lists cannot be trusted; empty when every hook is run or left out with a reason. */
  readonly errors: readonly string[];
}

/** Sorts every configured hook into `quick`, `full`, `alone` or the left-out list, and says what does not add up. Pure. */
export const sortHooks = (hooks: readonly ConfiguredHook[]): HookLists => {
  const quick: string[] = [];
  const full: string[] = [];
  const aloneList: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const hook of hooks) {
    if (seen.has(hook.id)) errors.push(`hook ${hook.id} is configured twice`);
    seen.add(hook.id);
    if (hook.id === 'treefmt' || !runsInPreCommit(hook)) continue;
    if (alone.has(hook.id)) aloneList.push(hook.id);
    else if (deferred.has(hook.id)) full.push(hook.id);
    else quick.push(hook.id);
  }
  const quickSet = new Set(quick);
  const leftOut: { id: string; reason: string }[] = [];
  for (const hook of hooks) {
    if (quickSet.has(hook.id)) {
      if (LEFT_OUT[hook.id] !== undefined)
        errors.push(
          `hook ${hook.id} is run by the gates but also listed as left out (scripts/ci/gate-hooks.ts LEFT_OUT): drop the line`,
        );
      continue;
    }
    const reason = LEFT_OUT[hook.id];
    if (reason === undefined)
      errors.push(
        `hook ${hook.id} is neither run by the gates nor in LEFT_OUT with a reason (scripts/ci/gate-hooks.ts): it would be judged by nothing`,
      );
    else if (reason.trim() === '')
      errors.push(`hook ${hook.id} is left out with an empty reason (scripts/ci/gate-hooks.ts)`);
    else leftOut.push({ id: hook.id, reason });
  }
  for (const id of Object.keys(LEFT_OUT))
    if (!seen.has(id))
      errors.push(
        `LEFT_OUT names ${id}, which no hook in .pre-commit-config.yaml has (scripts/ci/gate-hooks.ts): drop the line`,
      );
  if (hooks.length === 0 || quick.length === 0)
    errors.push('the hook configuration lists no gate to run (.pre-commit-config.yaml)');
  return { quick, full, alone: aloneList, leftOut, errors };
};

const main = (): number => {
  const mode = Bun.argv[2];
  if (mode !== 'quick' && mode !== 'full' && mode !== 'alone' && mode !== 'left-out')
    throw new Error('usage: gate-hooks.ts quick|full|alone|left-out');
  const lists = sortHooks(readHooks());
  if (lists.errors.length > 0) {
    for (const error of lists.errors) console.error(`❌ ${error}`);
    return 1;
  }
  if (mode === 'left-out') for (const { id, reason } of lists.leftOut) console.log(`${id}\t${reason}`);
  else for (const id of lists[mode]) console.log(id);
  return 0;
};

if (import.meta.main) process.exit(main());
