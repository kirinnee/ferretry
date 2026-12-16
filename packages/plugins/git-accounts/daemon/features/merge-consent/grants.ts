/**
 * The owner's per-session merge grants (owner decision, point 21): "only LEAD ferrets merge, never helpers, and only when he
 * granted it for that session; otherwise he merges."
 *
 * One small durable record per granted ferret (`state/git-accounts/merge-grants/<ferret>.json`): ferret, project, who, when.
 * What makes it narrow:
 * - only the owner writes it (the route's authority, not this file's), and only for a LEAD: a ferret with a lead is refused
 *   here too, so the rule holds whichever door a grant comes through;
 * - it applies only while the session is live: a ferret that was archived (or is not known to Ferrets just now) is no
 *   grant, and a grant a missing ferret leaves behind is swept when Ferrets says the ferret is gone;
 * - it names one project, so a grant in one project is nothing in another;
 * - a damaged or missing record reads as "no grant": every doubt falls back to the owner's own question.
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

export interface MergeGrantsDeps {
  readonly state: StatePort;
  readonly lineage: (ferret: string) => Promise<Lineage>;
  /** Whether the session is live: known to Ferrets and not archived. `false` when Ferrets cannot say. */
  readonly live: (ferret: string) => Promise<boolean>;
  /** The kernel's clock, as an ISO instant. */
  readonly now: () => string;
}

export type GrantAnswer =
  | { readonly ok: true; readonly grant: MergeGrant }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly sentence: string };

/** Grants read at most: one per granted lead ferret, a handful in practice; the wire answer holds 500. */
const MAX_GRANTS = 500;
const recordName = (ferret: string): string => ferret;

export class MergeGrants {
  constructor(private readonly deps: MergeGrantsDeps) {}

  /** Gives a lead ferret leave to merge in `project` for this session. A helper, an unknown or an ended ferret is refused. */
  async grant(ferret: string, project: string, by: string): Promise<GrantAnswer> {
    if (!MergeGrantFerretSchema.safeParse(ferret).success)
      return { ok: false, status: 400, sentence: 'That is not a ferret id.' };
    const lineage = await this.deps.lineage(ferret);
    if (lineage.kind === 'unknown')
      return { ok: false, status: 404, sentence: 'Ferretry does not know that ferret, so nothing was granted.' };
    if (lineage.kind === 'helper')
      return {
        ok: false,
        status: 409,
        sentence: `Only a lead ferret can be given leave to merge; this one is a helper of ${lineage.lead}. Grant ${lineage.lead} instead, and it merges what its helpers build.`,
      };
    if (!(await this.deps.live(ferret)))
      return { ok: false, status: 409, sentence: 'That ferret’s session has ended, so there is nothing to grant.' };
    const grant: MergeGrant = { ferret, project, by, at: this.deps.now() };
    const written = await this.deps.state.update(
      MergeGrantsState,
      () => ({ format: 1 as const, grant }),
      recordName(ferret),
    );
    if (!written.ok)
      return { ok: false, status: 409, sentence: 'The grant could not be recorded, so nothing was granted.' };
    return { ok: true, grant };
  }

  /** Takes the grant back. `true` when there was one. Never an error for a ferret that has none. */
  async revoke(ferret: string): Promise<boolean> {
    if (!MergeGrantFerretSchema.safeParse(ferret).success) return false;
    const had = (await this.#read(ferret)) !== undefined;
    await this.deps.state.remove(MergeGrantsState, recordName(ferret));
    return had;
  }

  /** The grant in force for this ferret in this project: it exists, names this project, and the session is live. */
  async find(ferret: string, project: string): Promise<MergeGrant | undefined> {
    const grant = await this.#read(ferret);
    if (grant === undefined || grant.project !== project) return undefined;
    return (await this.deps.live(ferret)) ? grant : undefined;
  }

  /** The grants in force, oldest first, optionally of one project. A grant of an ended session is not listed. */
  async list(project?: string): Promise<readonly MergeGrant[]> {
    const listed = await this.deps.state.list(MergeGrantsState).catch((): readonly string[] => []);
    const names = listed.slice(0, MAX_GRANTS);
    const out: MergeGrant[] = [];
    for (const name of names) {
      const ferret = name.replace(/\.json$/u, '');
      const grant = await this.#read(ferret);
      if (grant === undefined || (project !== undefined && grant.project !== project)) continue;
      if (await this.deps.live(ferret)) out.push(grant);
    }
    return out.toSorted((a, b) => a.at.localeCompare(b.at) || a.ferret.localeCompare(b.ferret));
  }

  /** The session is gone for good (archived, removed): its grant goes with it. */
  async forget(ferret: string): Promise<void> {
    if (MergeGrantFerretSchema.safeParse(ferret).success)
      await this.deps.state.remove(MergeGrantsState, recordName(ferret));
  }

  async #read(ferret: string): Promise<MergeGrant | undefined> {
    if (!MergeGrantFerretSchema.safeParse(ferret).success) return undefined;
    const read = await this.deps.state.read(MergeGrantsState, recordName(ferret)).catch(() => undefined);
    if (read === undefined || !read.ok) return undefined;
    const parsed = MergeGrantSchema.safeParse(read.value?.grant);
    // A record is named for its ferret: one filed under another name is no grant for either.
    return parsed.success && parsed.data.ferret === ferret ? parsed.data : undefined;
  }
}
