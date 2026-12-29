/**
 * Which credential this invocation presents, decided before anything is read or asked (S52, S53, S54, S58, S60).
 *
 * Copied from today's `credential.ts` with the older halves removed: the daemon always takes a ferret's bearer, so
 * there is no feature probe, no fallback to the admin token after a refusal, and an unprefixed pane value is not a
 * credential at all.
 */

import { FERRET_CREDENTIAL_NAMES, FERRET_MARKS } from '@ferretry/kernel/contract';

/** Every ferret session credential is minted with this prefix. */
export const SESSION_BEARER_PREFIX = 'fys_';

export type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The `fys_` credential this process was started with, if any: the documented name first, dsh's last ({@link FERRET_CREDENTIAL_NAMES}).
 * A blank or unprefixed value is absent.
 */
export function paneCredential(environment: Environment): string | undefined {
  for (const name of FERRET_CREDENTIAL_NAMES) {
    const value = environment[name]?.trim() ?? '';
    if (value.startsWith(SESSION_BEARER_PREFIX)) return value;
  }
  return undefined;
}

/** The ferret this process runs inside (`FY_SESSION_ID`); blank is absent. */
export function ownFerretId(environment: Environment): string | undefined {
  const value = environment.FY_SESSION_ID?.trim() ?? '';
  return value === '' ? undefined : value;
}

/**
 * Whether this process runs inside a ferret's pane: at least one mark of its launch is there; a blank value is absent. One is
 * enough because a harness may drop some of them from the shell it gives its agent (each has its own rule for the names).
 */
export function inPane(environment: Environment): boolean {
  return FERRET_MARKS.some(name => (environment[name]?.trim() ?? '') !== '');
}

/**
 * 1. `explicit`: `FY_TOKEN`, the owner's scripts and a remote daemon.
 * 2. `ferret`: a `fys_` credential in the environment. Decided from the credential alone, never from
 *    `FY_SESSION_ID`: the admin token file is not opened (S53), and every refusal the daemon gives is the answer (S54).
 * 3. `admin`: a person's own shell, or `--as-owner` set the ferret's credential aside (S58).
 * 4. `lost`: inside a ferret, and its credential did not reach this command. Nothing is presented: a ferret is never taken for
 *    the owner because something between its launch and this command dropped a variable.
 */
export type CredentialPlan =
  | { readonly kind: 'explicit'; readonly token: string }
  | { readonly kind: 'ferret'; readonly bearer: string }
  | { readonly kind: 'admin'; readonly why: 'person' | 'as-owner' }
  | { readonly kind: 'lost' };

export function credentialPlan(environment: Environment, options: { readonly asOwner: boolean }): CredentialPlan {
  const explicit = environment.FY_TOKEN?.trim() ?? '';
  if (explicit !== '') return { kind: 'explicit', token: explicit };
  const bearer = paneCredential(environment);
  if (options.asOwner) return { kind: 'admin', why: bearer === undefined ? 'person' : 'as-owner' };
  if (bearer !== undefined) return { kind: 'ferret', bearer };
  return inPane(environment) ? { kind: 'lost' } : { kind: 'admin', why: 'person' };
}

/** Said, with nothing sent, when a command runs inside a ferret whose own credential did not reach it. */
const LOST_CREDENTIAL_REFUSAL =
  'this ferret’s own session credential is missing here (FY_SESSION_TOKEN, starting with fys_), so nothing was sent and the host admin token is not used in its place: restart this ferret, or see whether its harness drops that variable from its shell';

/** The same inside a dsh ferret (dsh marks its shells with `DSH_SHELL`): the credential comes through a plugin there, so that is what to look at. */
const LOST_IN_DSH_REFUSAL =
  'this ferret’s own session credential did not reach its dsh shell (DSH_FERRETRY_SESSION, starting with fys_), so nothing was sent and the host admin token is not used in its place: Ferretry hands it over through a small dsh plugin, and this dsh did not load it; restart this ferret, and if it stays so, this dsh version no longer takes that plugin';

export const lostCredentialRefusal = (environment: Environment): string =>
  (environment.DSH_SHELL?.trim() ?? '') === '' ? LOST_CREDENTIAL_REFUSAL : LOST_IN_DSH_REFUSAL;

/**
 * Said on stderr when `--as-owner` sets the ferret's own credential aside: the daemon cannot tell the result from
 * the owner's shell, so the command's own output is the one place the act shows.
 */
export const AS_OWNER_NOTE = '--as-owner: acting with the host admin token, not this ferret’s credential';

/** What `fy doctor` says in a pane (S60): `FY_TOKEN` silently puts that ferret on the admin token. */
export function paneCredentialWarnings(environment: Environment): readonly string[] {
  if (!inPane(environment)) return [];
  if ((environment.FY_TOKEN?.trim() ?? '') === '') return [];
  return [
    'FY_TOKEN is set in this ferret’s environment, so its fy and tools present that token instead of the ferret’s own credential; unset it (a shell rc that exports it reaches every ferret)',
  ];
}

/** Said, whatever the verb, when a person-only call is made from a ferret's pane (S59, S61). `--as-owner` does not lift it. */
export const PERSON_ONLY_REFUSAL = "this is the owner's command; a ferret's pane can't run it";

/**
 * The verbs that act ONLY as the ferret they run in, presenting its own `fys_` credential and never `FY_TOKEN`,
 * `--as-owner` or the host's admin token: the daemon route behind each answers that ferret alone and refuses the owner
 * (`fy mcp token`: the renewed MCP sign-in header). Under the shared rule `FY_TOKEN` wins, so a ferret whose environment
 * also held it sent the admin token and was answered 403.
 */
const FERRET_ONLY_VERBS: ReadonlySet<string> = new Set(['mcp token']);

/** Whether the verb line (`mcp token`) acts only as the ferret it runs in. */
export const actsOnlyAsFerret = (line: string): boolean => FERRET_ONLY_VERBS.has(line);

/** Said, with exit 2 and nothing sent, when a ferret-only verb runs where no `fys_` pane credential is held. */
export const FERRET_ONLY_REFUSAL = (binary: string, line: string): string =>
  `${binary} ${line} needs this ferret’s own session credential (FY_SESSION_TOKEN, starting with fys_), which is not in this environment; it never uses FY_TOKEN or the admin token. Nothing was sent.`;
