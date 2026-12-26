/**
 * The facts Ferrets and the plugins that shape a ferret's start must spell the same way for Ferretry's own `pkill` and
 * `killall` (docs/ferret-limits.md, "pkill and killall"): the environment name that says WHERE the two files are, and the names
 * Terminals gives a ferret's slice and scopes. The product name is read off this package's own `@<product>/` scope, as
 * Terminals reads its own; a test in Terminals compares both spellings, so they cannot drift.
 */
const PACKAGE_NAME = '@ferretry/core-ferrets';
const scope = /^@([a-z0-9][a-z0-9._-]*)\//u.exec(PACKAGE_NAME)?.[1];
if (scope === undefined) throw new Error('the ferrets package name must be scoped by the product');

/** The variable a launch part sets so a harness hook learns the folder that holds our `pkill` and `killall`. Only a WHERE: the files never trust it. */
export const OWN_KILL_ENV = 'FERRETRY_OWN_KILL';

/** The fleet slice's stem: one ferret's slice is `<stem>-<escaped id>.slice`. */
export const FLEET_SLICE_STEM = `${scope.replaceAll('-', '_')}_fleet`;

/** What a ferret's harness scope and its terminals' scopes are named before the id and the nonce. */
export const AGENT_SCOPE_STEM = `${scope}-agent`;

/**
 * The two environment variables bash reads as the functions `pkill` and `killall` (its exported-function spelling), each a call
 * of our file by absolute path. A shell that rebuilds `PATH` in a start file (Debian's `/etc/profile`) still finds OUR function
 * first, because a function is looked up before any `PATH`. One writer: Terminals puts these in what an agent opens and nobody
 * spells the text twice. Never the person's own terminal, never the daemon's environment.
 */
const FUNCTION_NAMES = { pkill: 'BASH_FUNC_pkill%%', killall: 'BASH_FUNC_killall%%' } as const;

/** One absolute folder with no control character: what a function body can quote without surprise. */
const FOLDER_TEXT = /^\/[^\p{Cc}]*$/u;

/** `NAME` -> `VALUE` of the two functions for a folder, quoted for a folder with a space or a quote; none for a folder that is not one. */
export function ownKillFunctionVariables(folder: string): Readonly<Record<string, string>> {
  if (!FOLDER_TEXT.test(folder)) return {};
  const quoted = (file: string): string => `'${`${folder}/${file}`.replaceAll("'", `'\\''`)}'`;
  return {
    [FUNCTION_NAMES.pkill]: `() { ${quoted('pkill')} "$@"; }`,
    [FUNCTION_NAMES.killall]: `() { ${quoted('killall')} "$@"; }`,
  };
}

/**
 * The variable a launch part sets so a harness hook learns the folder that holds the program a ferret's plain `kill` asks
 * (`kill-look`). A folder of its own: never the one that goes on `PATH`. Only a WHERE: the program never trusts it.
 */
export const OWN_KILL_LOOK_ENV = 'FERRETRY_KILL_LOOK';
