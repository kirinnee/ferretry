/**
 * WHO MAY CHANGE A LOOP (PLAN §5). `loosens` has no actor, so the creator/lead check lives HERE, in the verbs:
 *
 *  - the owner may do anything;
 *  - a ferret may `new`, and `edit` / `tighten` / `pause` / `stop` a loop that it or one of ITS LEADS created (a loop made
 *    by its lead is its own to stop, never to loosen: a loosening is held whoever asks);
 *  - a ferret that is the live ferret of a RUN of the loop may `pause` or `stop` THAT loop, never anything else;
 *  - `resume`, `settings` and `halt` are the owner's alone.
 */
import type { LoopCaller } from './caller.ts';
import type { LoopRecord } from './store.ts';

export type LoopAct = 'new' | 'edit' | 'tighten' | 'pause' | 'stop' | 'resume' | 'settings' | 'halt';

/** Most loops one ferret may have made (a held loop is still a row): a runaway agent cannot fill the owner's agenda. */
export const MAX_LOOPS_PER_FERRET = 10;
/** How far up the lead chain a creator is looked for. */
export const MAX_LEAD_HOPS = 8;

const OWNER_ONLY: ReadonlySet<LoopAct> = new Set(['resume', 'settings', 'halt']);
const OWN_RUN_MAY: ReadonlySet<LoopAct> = new Set(['pause', 'stop']);

export interface AuthorityDeps {
  /** The ferret's lead, if it has one (`FerretsApi.get(id).parent`). */
  parentOf(ferret: string): Promise<string | undefined>;
  /** Whether `ferret` is the live ferret of a run of `loop`. */
  isLiveRunFerret(loop: string, ferret: string): Promise<boolean>;
}

export type Verdict = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

export class Authority {
  constructor(private readonly deps: AuthorityDeps) {}

  /** `loop` is undefined for `new`, `settings` and `halt` (no loop yet, or none at all). */
  async may(caller: LoopCaller, act: LoopAct, loop?: LoopRecord): Promise<Verdict> {
    if (caller.kind === 'owner') return { allowed: true };
    if (OWNER_ONLY.has(act))
      return { allowed: false, reason: `only the owner may ${act === 'halt' ? 'halt loops' : act}` };
    if (act === 'new' || loop === undefined) return { allowed: true };
    if (await this.isCreatorOrLead(caller.ferret, loop.creator)) return { allowed: true };
    if (OWN_RUN_MAY.has(act) && (await this.deps.isLiveRunFerret(loop.id, caller.ferret))) return { allowed: true };
    return {
      allowed: false,
      reason: `a ferret changes only loops that it or its lead created (${loop.id} was created by ${loop.creator})`,
    };
  }

  private async isCreatorOrLead(ferret: string, creator: string): Promise<boolean> {
    let current: string | undefined = ferret;
    const seen = new Set<string>();
    for (let hop = 0; current !== undefined && hop <= MAX_LEAD_HOPS && !seen.has(current); hop += 1) {
      if (current === creator) return true;
      seen.add(current);
      current = await this.deps.parentOf(current);
    }
    return false;
  }
}
