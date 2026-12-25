import type { AgendaBoardContext, AgendaFerretsContext } from '../../contract/index.ts';
import { MACHINE_AGENDA_ID } from '../../contract/snapshot/agenda.ts';
import type { Lineage, SubFerretDirectory } from '../lib/sub-ferret/index.ts';
import type { FerretReach } from '../lib/routes/visibility.ts';

/** Deepest lead chain the lineage walk follows (Ferrets' own bound); a longer one is not a lineage. */
const MAX_LINEAGE_DEPTH = 16;

/** Where one half of the context is read from: the `agenda.context:<key>` provider, or none while its plugin is off. */
export type AgendaContextSource = (
  key: 'ferrets' | 'board',
) => AgendaFerretsContext | AgendaBoardContext | 'unavailable';

/** What the routes and the service read of the daemon beyond the store: each reader looks the provider up again at every call. */
export interface BoundAgendaContext {
  /** Which ferrets exist: a board is only ever read or written for one that does. */
  readonly sessions: { has(ferret: string): Promise<boolean> };
  readonly subFerrets: SubFerretDirectory;
  /** The task a ferret works on: an ask that names none belongs to it. */
  readonly focus: { focusOf(ferret: string): Promise<{ readonly id: string } | null> };
  /** Lineage and the Warden's own sessions, for what a ferret may read of a Warden notice. */
  readonly reach: FerretReach;
}

/**
 * The agenda's lineage and task context, bound from `agenda.context` (docs/agenda.md). Each unavailable answer is the
 * SAFE side of its question, not the permissive one:
 *
 * - **which ferrets exist**: none does, so a write for an unknown ferret is refused (never "any well-formed id");
 * - **who started whom**: unreadable, said so ({@link SubFerretDirectory.readable}), so a raise is refused rather than
 *   put on the owner's agenda by a ferret that cannot be placed;
 * - **who the Warden started**: with Ferrets off, or a read that fails or finds nothing, the ferret counts as the Warden's, so its ask is
 *   read as a Warden ask (projected or omitted) and never plain by another ferret;
 * - **a focus task**: Board being off leaves an ask with the task it was raised with, which cannot widen anything.
 */
export function agendaContext(source: AgendaContextSource): BoundAgendaContext {
  const ferrets = (): AgendaFerretsContext | undefined => {
    const found = source('ferrets');
    return found === 'unavailable' ? undefined : (found as AgendaFerretsContext);
  };
  const board = (): AgendaBoardContext | undefined => {
    const found = source('board');
    return found === 'unavailable' ? undefined : (found as AgendaBoardContext);
  };
  /** One lookup of who started `id`: its answer carries both whether it could be read and the lead. */
  const lineageOf = async (id: string): Promise<Lineage> => {
    const found = ferrets();
    if (found === undefined) return { readable: false };
    try {
      return { readable: true, lead: await found.leadOf(id) };
    } catch {
      return { readable: false };
    }
  };
  return {
    sessions: {
      // The machine agenda is the daemon's own board, not a ferret: Ferrets knows no such session, and the owner's
      // machine routes and the Warden's standing notices write it. A ferret cannot reach it: an agent is confined to
      // its own session, and the ferret routes refuse its id.
      has: async id =>
        id === MACHINE_AGENDA_ID ||
        ((await ferrets()
          ?.has(id)
          .catch(() => false)) ??
          false),
    },
    subFerrets: {
      leadOf: async id => await ferrets()?.leadOf(id),
      addressOf: async id => (await ferrets()?.addressOf(id)) ?? id,
      readable: async id => (await lineageOf(id)).readable,
      lineage: async id => await lineageOf(id),
      // The owner-reach rule reads the record: mode (a missing one reads as `auto`, as the home rule does) and whether it still runs.
      // Ferrets off, or a ferret it cannot read, is no answer: the rule refuses.
      session: async id => {
        const found = await ferrets()
          ?.get(id)
          .catch(() => undefined);
        return found === undefined
          ? undefined
          : {
              mode: found.mode,
              ...(found.live === undefined ? {} : { live: found.live }),
              ...(found.birth === undefined ? {} : { birth: found.birth }),
            };
      },
    },
    focus: { focusOf: async id => (await board()?.focusOf(id)) ?? null },
    reach: {
      // The same rule as Ferrets' `mayTouch`: the ferret itself, or a ferret whose lead chain reaches it. A chain that
      // cannot be read is not a lineage.
      mayTouch: async (caller, target) => {
        const found = ferrets();
        if (found === undefined) return false;
        let current: string | undefined = target;
        for (let depth = 0; current !== undefined && depth <= MAX_LINEAGE_DEPTH; depth += 1) {
          if (current === caller) return true;
          current = await found.leadOf(current);
        }
        return false;
      },
      // Ferrets that cannot answer (off, a read that fails, or a ferret it cannot read: `get` says `undefined` for one)
      // is the Warden's: the unknown takes the SAFE side.
      startedByWarden: async ferret => {
        const found = ferrets();
        if (found === undefined) return true;
        try {
          const session = await found.get(ferret);
          return session === undefined || session.origin === 'warden';
        } catch {
          return true;
        }
      },
    },
  };
}
