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
