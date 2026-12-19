import type { RootName } from '../ports/roots.ts';

/**
 * What a hosted process may touch: ONLY what the host granted in its `welcome`, from the owner's manifest and never
 * more (the worker-grants idea, `../../host/worker-grants/wire.ts`). Nothing is ambient: no inherited environment, no
 * network, no other plugin's state, no secret value.
 *
 * GAP: a grant says what the host hands over. Whether the process can reach anything ELSE is the jail's job (Landlock
 * / `sandbox-exec`, CP-S1 and CP-5) and the slice's (memory, CPU). A process the host runs without a jail is not
 * sandboxed by this type, as a worker thread is not.
 */

/** One root, READ ONLY. The host resolved the path inside the owner's declared root; links and `..` stay refused there. */
export interface RootGrant {
  readonly name: RootName;
  readonly path: string;
  readonly access: 'read';
}

/** One of the owner's own declared state files, resolved by the host inside the owner's state folder. */
export interface StateGrant {
  /** The declared state name (`defineState`). */
  readonly name: string;
  readonly path: string;
}

export interface ProcessGrants {
  readonly roots: readonly RootGrant[];
  /**
   * Whether the process receives the Vault's keyed matcher to mask secrets in what it reads (digests and anchors under a
   * per-boot key, never a value), refreshed by a host event when a secret changes. The matcher's shape is Vault's.
   */
  readonly masks: boolean;
  readonly state: readonly StateGrant[];
}
