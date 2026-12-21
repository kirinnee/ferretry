/**
 * RUN ALLOWLIST: the only commands Warden presses Yes on. A command is let run ONLY when this says so; everything else,
 * and everything this has not thought of, is refused.
 *
 * ═══ WHY IT IS NOT THE MOVES CLASSIFIER ═══
 *
 * The Moves classifier answers "can I interrupt this", not "can I let it start": it calls `awk`, `sed`, `git -c k=v`,
 * `FOO=x git diff` and `find . '-delete'` safe, and each of those runs code or deletes. This file is a separate, closed
 * list owned by Warden. When in doubt, a command is left OUT.
 *
 * ═══ THE RULE, IN THREE GATES ═══
 *
 * 1. CHARSET. The command is ONE line, at most {@link RUN_LIMIT} characters, and every space-separated token matches
 *    `[A-Za-z0-9_./:=,@%+-]+`. So the text IS the argv: no quote, backslash, `$`, backtick, glob, brace, `~`, `;`, `&`,
 *    `|`, `<`, `>`, parenthesis, tab or newline can carry a second meaning past a reader.
 * 2. HEAD. The first token is exactly one of {@link SPECS} (a bare name, never a path, so an env assignment such as
 *    `GIT_EXTERNAL_DIFF=./x git diff` or `LD_PRELOAD=./x.so ls` is not a head and is refused), followed by that head's own
 *    option allowlist. An option not listed is refused. `git` is only `status|diff|log|show`: its second token must be
 *    that word, so `git -c`, `-C`, `--config-env`, `--git-dir`, `--work-tree` and `--exec-path` can never come first.
 * 3. PATHS. Every other argument is a relative path or a revision: not absolute, no `..`, not a bare `-`, not led by `:`
 *    or `=`, and never anything that names a secret place (`.git`, `.env*`, `.ssh`, `*.pem`, `*.key`, `id_*`, history
 *    files, `auth.json`, `hosts.yml`, credentials, secrets, tokens, `proc/`, `.pgpass`, `.s3cfg`, `.boto`, `*.tfstate`, `kubeconfig`, `.terraformrc`, `wallet.dat`, `.htpasswd`). Over-refusing is the point.
 *
 * ═══ PROOF LIMIT ═══
 *
 * This reads the argv, not the repository. A repository whose own `.git/config` or attributes name an external diff or
 * a fsmonitor, a symlink that points out of the folder, or a relative file that already holds a secret are outside what
 * the text can show. A command is judged as sent; what then runs is the ferret's own working folder's doing.
 * The program is named by its bare name, as `git` and `ls` are: a `fy` earlier on the ferret's PATH than the real one is outside what
 * the text can show (`fy rm` itself refuses what it cannot prove, and runs no `rm`).
 *
 * Pure and total: text in, a yes or no out.
 */

import { fyRmPaths } from './fy-rm-command.ts';

/** The longest command Warden reads as one plain command. */
export const RUN_LIMIT = 200;

/** One token of a command: the text IS the argv. */
const TOKEN = /^[A-Za-z0-9_./:=,@%+-]+$/u;

/** A path or revision that names a place secrets live (lower-cased before testing). Broad on purpose. */
const SECRET_PLACE = new RegExp(
  [
    String.raw`(?:^|[/:=])\.(?:git(?![a-z0-9_-])|gitconfig|gitmodules|ssh|aws|gnupg|netrc|npmrc|pypirc|pgpass|s3cfg|boto|terraformrc|htpasswd|kube|docker|codex|claude|ferretry|config|local|env|zsh|bash|profile)`,
    String.raw`\.(?:pem|key|p12|pfx|crt|cer|keystore|kdbx)$`,
    'id_',
    'history',
    String.raw`auth\.json`,
    String.raw`hosts\.ya?ml`,
    String.raw`kubeconfig`,
    String.raw`wallet\.dat`,
    String.raw`\.tfstate`,
    'credential',
    'secret',
    'token',
    'passw',
    'private',
    'shadow',
    String.raw`api[_-]?key`,
    String.raw`(?:^|[/:=])proc(?:/|$)`,
  ].join('|'),
  'u',
);

/** Whether an argument that is not a flag is a path or revision this may read. */
const pathOk = (token: string): boolean =>
  !/^[-/:=]/u.test(token) && !token.includes('..') && !SECRET_PLACE.test(token.toLowerCase());

/** One head's options and how many arguments it takes. */
interface Spec {
  /** A flag that takes no value (one or several letters together). */
  readonly flags: RegExp;
  /** Flags whose next token is a count, such as `-n 5`. */
  readonly counted?: ReadonlySet<string>;
  /** Whether the first argument is a pattern rather than a path (grep, rg). */
  readonly pattern?: true;
  /** The fewest and most path arguments; a command that reads stdin or the whole tree by default needs one. */
  readonly paths: readonly [min: number, max: number];
}

const NEVER = /^(?!)/u;
const COUNT = /^\+?\d{1,6}$/u;
const SEARCH = (flags: RegExp): Spec => ({
  flags,
  counted: new Set(['-m', '-A', '-B', '-C']),
  pattern: true,
  paths: [1, 99],
});

/** Plain reads. Each lists the flags it may carry; there are no others. */
const SPECS: Readonly<Record<string, Spec>> = {
  ls: { flags: /^-[alhAtrSdF1R]+$/u, paths: [0, 99] },
  pwd: { flags: NEVER, paths: [0, 0] },
  cat: { flags: /^-[nbs]+$/u, paths: [1, 99] },
  head: { flags: /^-(?:[qv]+|\d+)$/u, counted: new Set(['-n', '-c']), paths: [1, 99] },
  tail: { flags: /^-(?:[qv]+|\d+)$/u, counted: new Set(['-n', '-c']), paths: [1, 99] },
  wc: { flags: /^-[lwcmL]+$/u, paths: [1, 99] },
  grep: SEARCH(/^-[nivwxclLHhFEosq]+$/u),
  rg: SEARCH(/^-[nivwxclHFosqIS]+$/u),
};

const GIT_SHOW =
  /^-(?:p|w|\d+|U\d+)$|^--(?:stat|shortstat|numstat|name-only|name-status|summary|oneline|graph|decorate|no-decorate|abbrev-commit|no-merges|merges|first-parent|patch|no-patch|raw|full-index|no-color|color=never|cached|staged|max-count=\d{1,6})$/u;

/** The only git there is: reading the repository's state and history. No config, no output file, no external program. */
const GIT: Readonly<Record<string, Spec>> = {
  status: {
    flags: /^-(?:s|b|sb|bs|u(?:no|normal|all)?)$|^--(?:short|branch|porcelain(?:=v[12])?|ignored|long)$/u,
    paths: [0, 99],
  },
  diff: { flags: GIT_SHOW, counted: new Set(['-n']), paths: [0, 99] },
  log: { flags: GIT_SHOW, counted: new Set(['-n']), paths: [0, 99] },
  show: { flags: GIT_SHOW, counted: new Set(['-n']), paths: [0, 99] },
};

/** A table's own entry: a head such as `constructor` is no entry. */
const own = (table: Readonly<Record<string, Spec>>, key: string): Spec | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** The arguments of a command, or `undefined` when an option is not on the head's list. */
function argumentsOf(tokens: readonly string[], spec: Spec): readonly string[] | undefined {
  const given: string[] = [];
  let ended = false;
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at] as string;
    if (!ended && token === '--') ended = true;
    else if (!ended && token.startsWith('-')) {
      if (spec.counted?.has(token) === true) {
        if (!COUNT.test(tokens[at + 1] ?? '')) return undefined;
        at += 1;
      } else if (!spec.flags.test(token)) return undefined;
    } else given.push(token);
  }
  return given;
}

/** Whether Warden may let this command run. Anything not plainly listed is `false`. */
export function isAllowedRun(command: string): boolean {
  if (command.length > RUN_LIMIT) return false;
  // Ferrets rechecks the credential's own work folder and every path before an atomic trash move; it never runs rm.
  if (fyRmPaths(command) !== undefined) return true;
  const tokens = command.split(' ');
  if (!tokens.every(token => TOKEN.test(token))) return false;
  const [head, ...rest] = tokens as [string, ...string[]];
  const spec = head === 'git' ? own(GIT, rest[0] ?? '') : own(SPECS, head);
  if (spec === undefined) return false;
  const given = argumentsOf(head === 'git' ? rest.slice(1) : rest, spec);
  if (given === undefined) return false;
  const [pattern, paths] = spec.pattern === true ? [given.slice(0, 1), given.slice(1)] : [[], given];
  const [fewest, most] = spec.paths;
  const wanted = spec.pattern === true ? pattern.length === 1 : true;
  return wanted && paths.length >= fewest && paths.length <= most && paths.every(pathOk);
}
