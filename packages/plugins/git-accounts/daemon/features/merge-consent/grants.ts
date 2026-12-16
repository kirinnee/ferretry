/**
 * The owner's per-session merge grants (owner decision, point 21): "only LEAD ferrets merge, never helpers, and only when he
 * granted it for that session; otherwise he merges."
 *
 * One small durable record per granted ferret (`state/git-accounts/merge-grants/<ferret>.json`): ferret, project, who, when.
 * What makes it narrow:
 * - only the owner writes it (the route's authority, not this file's), and only for a LEAD: a ferret with a lead is refused
 *   here too, so the rule holds whichever door a grant comes through;
 * - it applies only while the session is live, and that is asked of Ferrets' own roster every time a grant is read (so the
 *   dispatch of a merge looks at the session as it is NOW), never remembered from an event: a ferret that was archived or
 *   removed is no grant, and the record it leaves behind is swept the moment any read sees the session gone and again at
 *   boot. The `ferrets.changed` event is only the fast path that removes it sooner; an event lost in a crash changes nothing;
 * - it names one project, so a grant in one project is nothing in another;
 * - a damaged or missing record reads as "no grant": every doubt falls back to the owner's own question;
 * - asking again for the same grant changes nothing and keeps who gave it and when.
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

/**
 * Where a session stands, read from Ferrets' roster as it is now.
 * `live`: known and not stopped; `stopped`: known and not running (a grant waits, and applies to nothing meanwhile);
 * `gone`: archived or removed, which ends the grant for good; `unknown`: Ferrets cannot say, which is never a yes and
 * never grounds to delete a record.
 */
export type SessionStanding = 'live' | 'stopped' | 'gone' | 'unknown';

export interface MergeGrantsDeps {
  readonly state: StatePort;
  readonly lineage: (ferret: string) => Promise<Lineage>;
  /** The session as it stands now. A Ferrets that is off or cannot answer is `unknown`. */
  readonly session: (ferret: string) => Promise<SessionStanding>;
  /** The kernel's clock, as an ISO instant. */
  readonly now: () => string;
}

export type GrantAnswer =
  | { readonly ok: true; readonly grant: MergeGrant }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly sentence: string };

/** Grants shown at most (the wire answer holds 500); the scan looks at more records than that, so a long list never hides one. */
const MAX_GRANTS = 500;
const MAX_SCAN = 5_000;
const recordName = (ferret: string): string => ferret;

export class MergeGrants {
  /** Whether a full sweep has seen every session answer since this process started. */
  #swept = false;

  constructor(private readonly deps: MergeGrantsDeps) {}

  /**
   * Gives a lead ferret leave to merge in `project` for this session. A helper, an unknown or an ended ferret is refused.
   * A repeat of the grant that is already there changes nothing: the record, its giver and its time stay as they were.
   */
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
    const standing = await this.deps.session(ferret);
    if (standing === 'gone' || standing === 'unknown')
      return { ok: false, status: 409, sentence: 'That ferret’s session has ended, so there is nothing to grant.' };
    const held = await this.#read(ferret);
    if (held !== undefined && held.project === project) return { ok: true, grant: held };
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

  /** The grant in force for this ferret in this project: it exists, names this project, and the session is live now. */
  async find(ferret: string, project: string): Promise<MergeGrant | undefined> {
    const grant = await this.#read(ferret);
    if (grant === undefined || grant.project !== project) return undefined;
    const standing = await this.deps.session(ferret);
    if (standing === 'gone') {
      await this.forget(ferret).catch(() => undefined);
      return undefined;
    }
    if (standing !== 'live') return undefined;
    await this.#sweepOnce();
    return grant;
  }

  /** The grants in force, oldest first, optionally of one project. A grant of an ended session is not listed (and is swept). */
  async list(project?: string): Promise<readonly MergeGrant[]> {
    const out: MergeGrant[] = [];
    for (const ferret of await this.#recorded()) {
      const grant = await this.#read(ferret);
      if (grant === undefined || (project !== undefined && grant.project !== project)) continue;
      const standing = await this.deps.session(ferret);
      if (standing === 'gone') await this.forget(ferret).catch(() => undefined);
      else if (standing === 'live') out.push(grant);
    }
    return out.toSorted((a, b) => a.at.localeCompare(b.at) || a.ferret.localeCompare(b.ferret)).slice(0, MAX_GRANTS);
  }

  /** The session is gone for good (archived, removed): its grant goes with it. */
  async forget(ferret: string): Promise<void> {
    if (MergeGrantFerretSchema.safeParse(ferret).success)
      await this.deps.state.remove(MergeGrantsState, recordName(ferret));
  }

  /**
   * Removes every grant whose session Ferrets says is gone (archived or removed). It is the durable counterpart of the
   * `ferrets.changed` event: run at boot and once on the first read, so a cleanup an event lost in a crash is still done.
   * A session Ferrets cannot answer for keeps its record, and the sweep is tried again on the next read.
   */
  async sweep(): Promise<void> {
    let complete = true;
    for (const ferret of await this.#recorded()) {
      const standing = await this.deps.session(ferret);
      if (standing === 'gone') await this.forget(ferret).catch(() => (complete = false));
      else if (standing === 'unknown') complete = false;
    }
    this.#swept = complete;
  }

  async #sweepOnce(): Promise<void> {
    if (!this.#swept) await this.sweep().catch(() => undefined);
  }

  /** The ferret ids with a record, as many as the scan holds. */
  async #recorded(): Promise<readonly string[]> {
    const listed = await this.deps.state.list(MergeGrantsState).catch((): readonly string[] => []);
    return listed.slice(0, MAX_SCAN).map(name => name.replace(/\.json$/u, ''));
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
