/** The one place `FY_RELAY_DIRECTORY_ORIGIN` is read, beside `FY_UPDATE_CHECK` (`docs/relay-protocol.md`). */
import type { RelayDirectoryChoice } from '../contract/ports.ts';

const RELAY_DIRECTORY_SWITCH = 'FY_RELAY_DIRECTORY_ORIGIN';

/** The default: ask the build's own hosted directory. */
export const HOSTED_RELAY_DIRECTORY: RelayDirectoryChoice = Object.freeze({ kind: 'hosted' as const });

/** `FY_RELAY_DIRECTORY_ORIGIN` as the process environment states it (the one read, taken at boot). */
export const relayDirectoryFrom = (env: Readonly<Record<string, string | undefined>>): RelayDirectoryChoice =>
  parseRelayDirectory(env[RELAY_DIRECTORY_SWITCH]);

/** Blank is no override, `off` asks no directory at all, anything else is the directory's origin as written. */
export function parseRelayDirectory(raw: string | undefined): RelayDirectoryChoice {
  const value = raw?.trim() ?? '';
  if (value === '') return HOSTED_RELAY_DIRECTORY;
  if (value === 'off') return { kind: 'off' };
  return { kind: 'origin', origin: value };
}
