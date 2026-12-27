/**
 * `cloudflared`: WHERE IT IS, HOW IT IS STARTED, AND WHAT IT SAYS — `docs/relay-protocol.md` §15.
 *
 * WHERE IT COMES FROM. The Nix package names its own copy, the Homebrew cask depends on the formula, and anywhere else
 * a person's press installs Cloudflare's own release file, pinned by size and SHA-256 in this repository
 * (`program-release.ts`). Nothing is ever loaded without that press, and the person's own program always goes first.
 * Without one the carrier is off, and the boot and `fyd --check` say so with the remedy.
 *
 * THE CONNECTOR TOKEN NEVER APPEARS IN AN ARGUMENT. Argument vectors are world-readable in a process
 * list, so the token travels in the child's environment as `TUNNEL_TOKEN` — which `cloudflared tunnel
 * run` reads for exactly this reason — and {@link CLOUDFLARED_ARGUMENTS} is a constant with no slot a
 * token could be put into.
 */

import { TUNNEL_PROGRAM_CHANGED, TUNNEL_PROGRAM_MISSING } from '../../../contract/index.ts';

/** The operator's explicit path to the binary. It wins over the search, and does not fall back. */
export const CLOUDFLARED_OVERRIDE_VARIABLE = 'FY_CLOUDFLARED';

/** The variable `cloudflared tunnel run` reads its connector token from. */
export const CONNECTOR_TOKEN_VARIABLE = 'TUNNEL_TOKEN';

/**
 * The whole argument vector, from §15: a remotely managed tunnel, run with the token from the
 * environment, over QUIC, and never replacing its own binary — an auto-update would swap the
 * executable the operator's package manager installed for one nobody chose.
 */
export const CLOUDFLARED_ARGUMENTS: readonly string[] = Object.freeze([
  'tunnel',
  '--no-autoupdate',
  'run',
  '--protocol',
  'quic',
]);

/** Where this daemon found `cloudflared`, or why it did not. */
export type CloudflaredLocation =
  | { readonly kind: 'found'; readonly path: string; readonly via: 'override' | 'path' | 'ferretry' }
  /** `named`: the path `FY_CLOUDFLARED` names and nothing runs at. */
  | { readonly kind: 'absent'; readonly reason: string; readonly named?: string };

/**
 * Finds the binary. A port because asking the filesystem is not something a domain module does. It may answer later:
 * the kernel's lookup (`kernel.paths.locate`) is asynchronous, today's environment-and-PATH finder was not.
 */
export interface CloudflaredLocatorPort {
  locate(): CloudflaredLocation | Promise<CloudflaredLocation>;
}

/** The sentence for a named override that names nothing runnable. It does NOT fall back to `PATH`. */
export function cloudflaredOverrideRefusal(path: string): CloudflaredLocation {
  return {
    kind: 'absent',
    named: path,
    reason: `${CLOUDFLARED_OVERRIDE_VARIABLE} names ${path}, which is not an executable file`,
  };
}

/** The sentence for a search that found nothing. */
export const CLOUDFLARED_NOT_ON_PATH: CloudflaredLocation = Object.freeze({
  kind: 'absent' as const,
  reason: TUNNEL_PROGRAM_MISSING,
});

/** The sentence for Ferretry's own copy that is no longer the file it put there: it is not started, and nothing is guessed. */
export const CLOUDFLARED_CHANGED = TUNNEL_PROGRAM_CHANGED;

const NO_CARRIER = ', so this daemon has no tunnel carrier';

/** The remedy, in one line: the consequence, then what to do. Nothing is loaded until a person presses Install. */
export function cloudflaredRemedy(reason: string): string {
  return (
    `${reason}${NO_CARRIER} — install it in the app (Settings › Connection, or Computer ` +
    `tools), with Homebrew (brew install cloudflared) or with your package manager, or set ` +
    `${CLOUDFLARED_OVERRIDE_VARIABLE} to its path and restart; then turn the tunnel on again.`
  );
}

/** Whether the carrier's sentence says it is off for want of the program (the remedy above), and not for another reason. */
export const lacksProgram = (sentence: string): boolean => sentence.includes(NO_CARRIER);

/**
 * What `cloudflared` inherits from the daemon's environment: where to find programs, whose home it is,
 * which certificates to trust, the clock's zone — and nothing else.
 *
 * AN ALLOWLIST, NOT THE DAEMON'S ENVIRONMENT. The daemon's environment can hold the operator's secrets
 * and provider credentials, and `cloudflared` is a third-party binary that needs none of them; it also
 * reads `TUNNEL_*` variables as flags, so a stray one in the daemon's environment would silently change
 * how the connector runs. The token is added on top by {@link connectorEnvironment}.
 */
export const CONNECTOR_INHERITED_VARIABLES: readonly string[] = Object.freeze([
  'PATH',
  'HOME',
  'TMPDIR',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NIX_SSL_CERT_FILE',
]);

/** The daemon's environment narrowed to {@link CONNECTOR_INHERITED_VARIABLES}. */
export function connectorBaseEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const inherited: Record<string, string> = {};
  for (const name of CONNECTOR_INHERITED_VARIABLES) {
    const value = environment[name];
    if (value !== undefined) inherited[name] = value;
  }
  return inherited;
}

/**
 * The connector's environment ADDITIONS: the token, and nothing else. The process adapter merges this
 * over the daemon's own environment for that one child and never writes it anywhere.
 */
export function connectorEnvironment(token: string): Readonly<Record<string, string>> {
  return { [CONNECTOR_TOKEN_VARIABLE]: token };
}

/** What one line of `cloudflared`'s log says about its edge connections, when it says anything. */
export type ConnectorEvent =
  | { readonly kind: 'registered'; readonly connection: string }
  | { readonly kind: 'unregistered'; readonly connection: string };

const CONNECTION_INDEX = /\bconnIndex=(\d+)/u;

/**
 * Reads `Registered tunnel connection connIndex=0 …` and `Unregistered tunnel connection connIndex=0`.
 *
 * `cloudflared` holds up to four edge connections and logs each by its index, so registration is a SET
 * of indices rather than a flag: one connection dropping while three stay up is still a reachable
 * tunnel. A line with no index is counted as connection `0`, so a format change degrades to "one
 * connection" rather than to "never registered".
 */
export function connectorEvent(line: string): ConnectorEvent | undefined {
  const connection = CONNECTION_INDEX.exec(line)?.[1] ?? '0';
  if (line.includes('Unregistered tunnel connection')) return { kind: 'unregistered', connection };
  if (line.includes('Registered tunnel connection')) return { kind: 'registered', connection };
  return undefined;
}
