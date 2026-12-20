/**
 * What the person chose to do about FUTURE versions of an install (`<FY_HOME>/state/registry-install-prefs.json`):
 * hold it where it is, or skip one version. Kept apart from `registry-installs.json`, which records what was
 * written and stays at version 1. Nothing here ever acts on its own: a hold or a skip only changes what a reader
 * SAYS about an install, and an update is always the person's act.
 */
import { RegistryInstallIdSchema, type RegistryInstallPrefsRequest } from '../boundary.ts';
import { z } from 'zod';

const REGISTRY_INSTALL_PREFS_SCHEMA_VERSION = 1 as const;

const RegistryInstallPrefSchema = z.strictObject({
  hold: z.literal(true).optional(),
  skippedVersion: z.number().int().min(1).optional(),
});
export type RegistryInstallPref = z.infer<typeof RegistryInstallPrefSchema>;

export const RegistryInstallPrefsStateSchema = z.strictObject({
  schemaVersion: z.literal(REGISTRY_INSTALL_PREFS_SCHEMA_VERSION),
  installs: z.record(RegistryInstallIdSchema, RegistryInstallPrefSchema),
});
export type RegistryInstallPrefsState = z.infer<typeof RegistryInstallPrefsStateSchema>;

export const EMPTY_REGISTRY_INSTALL_PREFS: RegistryInstallPrefsState = {
  schemaVersion: REGISTRY_INSTALL_PREFS_SCHEMA_VERSION,
  installs: {},
};

export interface RegistryInstallPrefsStore {
  /** The prefs; an empty set when there is no file yet. Throws a `RegistryInstallStateError` on a damaged file. */
  read(): Promise<RegistryInstallPrefsState>;
  write(state: RegistryInstallPrefsState): Promise<void>;
}

/** The pref after a request: `hold: false` and `skippedVersion: null` clear; what the request leaves out stays. */
export function mergedPref(
  current: RegistryInstallPref | undefined,
  request: RegistryInstallPrefsRequest,
): RegistryInstallPref {
  const hold = request.hold === undefined ? current?.hold === true : request.hold;
  const skippedVersion =
    request.skippedVersion === undefined ? current?.skippedVersion : (request.skippedVersion ?? undefined);
  return { ...(hold ? { hold: true as const } : {}), ...(skippedVersion === undefined ? {} : { skippedVersion }) };
}

/** `state` with the install's pref set, or removed when nothing is left of it. */
export function withPref(
  state: RegistryInstallPrefsState,
  installId: string,
  pref: RegistryInstallPref,
): RegistryInstallPrefsState {
  const { [installId]: _gone, ...rest } = state.installs;
  const empty = pref.hold === undefined && pref.skippedVersion === undefined;
  return { ...state, installs: empty ? rest : { ...rest, [installId]: pref } };
}
