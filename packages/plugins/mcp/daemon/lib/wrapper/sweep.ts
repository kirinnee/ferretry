import { MCP_WRAPPER_SWEEP_MS } from '../../../contract/index.ts';

/** One live grant, as the directory names it. */
export interface SweepGrant {
  readonly server: string;
  readonly ferret: string;
  readonly grantedAt: number;
}

export interface SweepInput {
  readonly grants: readonly SweepGrant[];
  readonly now: number;
  /** The ferrets that are running now (every state but stopped). */
  readonly running: ReadonlySet<string>;
  /**
   * The servers each running ferret's launch would be given a wrapper for now. A ferret with no entry is one whose launch could not
   * be read this time: its grants are kept for now (a failed read never ends a working ferret's access), the next sweep asks again.
   */
  readonly bound: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * WHICH GRANTS END (the sweep, every {@link MCP_WRAPPER_SWEEP_MS}): the grant of a ferret that is not running, and the grant on a
 * server its launch no longer holds (the profile changed, the login moved, the server was signed out). The event that says so
 * can be missed; the sweep is what bounds the miss to two sweeps. A grant younger than one sweep is kept: its launch may not have
 * been recorded as running yet.
 */
export function grantsToEnd(input: SweepInput): readonly SweepGrant[] {
  return input.grants.filter(grant => {
    if (input.now - grant.grantedAt < MCP_WRAPPER_SWEEP_MS) return false;
    if (!input.running.has(grant.ferret)) return true;
    const bound = input.bound.get(grant.ferret);
    return bound !== undefined && !bound.has(grant.server);
  });
}
