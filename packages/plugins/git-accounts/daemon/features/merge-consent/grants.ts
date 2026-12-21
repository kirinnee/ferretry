/**
 * THE OLD PER-SESSION MERGE GRANTS, ENDED (D18). Leave to merge is now the owner's word on a TOPIC (`lib/merge-grant`), read
 * at the moment of a merge; nothing is migrated, because a yes to one ferret for one session is not a yes to a topic. The
 * records written before stay readable ONLY to say they ended (`fy merge grants`) and can be deleted (`fy merge revoke`).
 * Nothing that decides a merge reads this file, and nothing writes a record.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import {
  type MergeGrant,
  MergeGrantFerretSchema,
  MergeGrantSchema,
  MergeGrantsState,
} from '../../../contract/index.ts';

/** Who started a ferret, as the merge rules read it. `unknown`: Ferrets could not say, which is never read as "a lead". */
export type Lineage =
  | { readonly kind: 'lead' }
  /** `lead` is what `fy send` takes to reach the lead: its callsign when it has one, else its id. */
  | { readonly kind: 'helper'; readonly lead: string }
  | { readonly kind: 'unknown' };

/** Records shown at most (the wire answer holds 500). */
const MAX_GRANTS = 500;

export class EndedGrants {
  constructor(private readonly state: StatePort) {}

  /** The old records, oldest first. A damaged record is left out: it says nothing. */
  async list(): Promise<readonly MergeGrant[]> {
    const listed = await this.state.list(MergeGrantsState).catch((): readonly string[] => []);
    const out: MergeGrant[] = [];
    for (const name of listed.slice(0, MAX_GRANTS)) {
      const read = await this.state.read(MergeGrantsState, name.replace(/\.json$/u, '')).catch(() => undefined);
      const parsed = MergeGrantSchema.safeParse(read?.ok === true ? read.value?.grant : undefined);
      if (parsed.success) out.push(parsed.data);
    }
    return out.toSorted((a, b) => a.at.localeCompare(b.at) || a.ferret.localeCompare(b.ferret));
  }

  /** Deletes one ferret's old record. Never an error for a ferret that has none. */
  async remove(ferret: string): Promise<void> {
    if (MergeGrantFerretSchema.safeParse(ferret).success) await this.state.remove(MergeGrantsState, ferret);
  }
}
