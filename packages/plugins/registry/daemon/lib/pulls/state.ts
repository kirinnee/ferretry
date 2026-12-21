/**
 * What this machine knows about items the publisher pulled back, and publishers it will not run code plugins from
 * (`<FY_HOME>/state/registry/pulls.json`). Kept apart from `installs.json`, which records what was written and stays at
 * version 1. Ids and names only. Nothing here ever writes a file of an install: it changes what a reader SAYS about one, and
 * whether a code plugin runs, and only ever in the narrower direction (a person lifts a block; nothing else widens).
 */
import { z } from 'zod';
import {
  DaemonIdSchema,
  InstantSchema,
  REGISTRY_BLOCKED_MAX,
  RegistryLabelSchema,
  SharedRegistryIdSchema,
  SharedRegistryItemIdSchema,
} from '../boundary.ts';

const REGISTRY_PULLS_SCHEMA_VERSION = 1 as const;

export const RegistryPullsStateSchema = z.strictObject({
  schemaVersion: z.literal(REGISTRY_PULLS_SCHEMA_VERSION),
  /** Registry id → the newest manifest revision whose withdrawals were taken, so an older list cannot undo a newer one. */
  revisions: z.record(SharedRegistryIdSchema, z.number().int().min(1)),
  /** An item one of this machine's installs came from, which its publisher withdrew. */
  withdrawn: z
    .array(
      z.strictObject({
        publisher: DaemonIdSchema,
        registryId: SharedRegistryIdSchema,
        itemId: SharedRegistryItemIdSchema,
        at: InstantSchema,
      }),
    )
    .max(10_000),
  /** Publisher daemon id → when it was blocked and the name it gave itself then. */
  blocked: z
    .record(
      DaemonIdSchema,
      z.strictObject({
        name: RegistryLabelSchema,
        at: InstantSchema,
        /** Code plugins of this publisher the last pass could not park; absent when none. Read again at boot. */
        incomplete: z.number().int().positive().optional(),
      }),
    )
    .refine(
      blocked => Object.keys(blocked).length <= REGISTRY_BLOCKED_MAX,
      `at most ${REGISTRY_BLOCKED_MAX} publishers`,
    ),
});
export type RegistryPullsState = z.infer<typeof RegistryPullsStateSchema>;

export const EMPTY_REGISTRY_PULLS: RegistryPullsState = {
  schemaVersion: REGISTRY_PULLS_SCHEMA_VERSION,
  revisions: {},
  withdrawn: [],
  blocked: {},
};

export interface RegistryPullsStore {
  /** The state; an empty one when there is no file yet. Throws a `RegistryInstallStateError` on a damaged file. */
  read(): Promise<RegistryPullsState>;
  write(state: RegistryPullsState): Promise<void>;
}

/** The words a parked plugin's row says. One place, so the app and the daemon never differ. */
export const WITHDRAWN_REASON = 'Withdrawn by its publisher';
export const blockedReason = (publisherName: string): string => `You blocked plugins from ${publisherName}`;
