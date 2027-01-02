import type { AgendaBoardContext, AgendaContextSession, AgendaFerretsContext } from '../../contract/index.ts';
import { MACHINE_AGENDA_ID } from '../../contract/snapshot/agenda.ts';
import type { Lineage, SubFerretDirectory } from '../lib/sub-ferret/index.ts';
import type { RaiserLook } from '../lib/background-raise.ts';
import { FOR_GOOD } from '../lib/stopped.ts';
import type { FerretReach } from '../lib/routes/visibility.ts';
import type { TypedIn } from '../lib/routes/typed-calls.ts';

/** Deepest lead chain the lineage walk follows (Ferrets' own bound); a longer one is not a lineage. */
const MAX_LINEAGE_DEPTH = 16;
/** The id of work outside every project: all of it stands on ONE board, and that is no project two ferrets share. */
const UNFILED = 'unfiled';

/** Where one half of the context is read from: the `agenda.context:<key>` provider, or none while its plugin is off. */
export type AgendaContextSource = (
  key: 'ferrets' | 'board',
) => AgendaFerretsContext | AgendaBoardContext | 'unavailable';

/** What the routes and the service read of the daemon beyond the store: each reader looks the provider up again at every call. */
export interface BoundAgendaContext {
  /** Which ferrets exist: a board is only ever read or written for one that does. */
  readonly sessions: { has(ferret: string): Promise<boolean> };
  readonly subFerrets: SubFerretDirectory;
  /** Whether a ferret works in the background and whether it still runs; `undefined` for one nobody knows, a rejection when it cannot be read. */
  readonly look: (ferret: string) => Promise<RaiserLook | undefined>;
  /**
   * Since when a ferret is stopped; {@link FOR_GOOD} for one that is there no more, `undefined` for one that is not stopped (it sleeps, restarts, works) or
   * that cannot be read. A rejection while nobody can say.
   */
  readonly stoppedAt: (ferret: string) => Promise<string | undefined>;
  /** The task a ferret works on: an ask that names none belongs to it. */
  readonly focus: { focusOf(ferret: string): Promise<{ readonly id: string } | null> };
  /** The project a ferret works in; `undefined` for none, for one nobody knows and for one nobody can say (see `projectKnown`). */
  readonly projectOf: (ferret: string) => Promise<string | undefined>;
  /** The ferrets of a task; none while no plugin has tasks. */
  readonly ferretsOf: (task: string) => Promise<readonly string[]>;
  /** What the tidy-up rules read of one ferret: whether it ENDED FOR GOOD, its project and who started it. `undefined` when it cannot be read (then it is living). */
  readonly facts?: (ferret: string) => Promise<
    | {
        readonly ended: boolean;
        readonly stoppedAt?: string;
        readonly project?: string;
        readonly parent?: string;
        /** The Warden started it. */
        readonly warden?: true;
      }
    | undefined
  >;
  /** The tasks of a ferret; `undefined` while no plugin has tasks (nothing is then known of what is asked about them). */
  readonly tasksOf: (ferret: string) => Promise<readonly string[] | undefined>;
  /** Lineage and the Warden's own sessions, for what a ferret may read of a Warden notice. */
  readonly reach: FerretReach;
  /** The ferret in whose terminal a call was typed; a person's where Ferrets is off. */
  readonly typedIn: TypedIn;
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
  /** One ferret's own project: the record's stamp where there is one; else the Board's answer, from the folder in the record (a start writes no stamp). */
  const ownProject = async (session: AgendaContextSession): Promise<string | undefined> => {
    if (session.projectId !== undefined && session.projectId !== UNFILED) return session.projectId;
    const found = await board()?.projectOf?.(session.id);
    return found === UNFILED ? undefined : found;
  };
  /** The lead at the top of a ferret's chain, itself for a lead; `undefined` for a chain that cannot be read, never ends, or holds a ferret the Warden started. */
  const rootOf = async (session: AgendaContextSession): Promise<AgendaContextSession | undefined> => {
    let at = session;
    for (let depth = 0; depth < MAX_LINEAGE_DEPTH; depth += 1) {
      if (at.origin === 'warden') return undefined;
      if (at.parent === undefined) return at;
      const above = await ferrets()?.get(at.parent);
      if (above === undefined) return undefined;
      at = above;
    }
    return undefined;
  };
  /**
   * WHICH PROJECT A FERRET WORKS IN: one answer for everything that asks whether two ferrets share one (whose topics and items a ferret is told
   * of, on whose topics its items stand, whose it may join or tidy). A HELPER answers its root lead's project, and only when its own is the same:
   * the lead that starts it chooses its folder, and may name another project's. A ferret the Warden started, and one below it, looks after ferrets of
   * every project and is of none: what makes that so is that it is started with no parent in a scratch folder of its own, which is of no
   * project (no start writes an origin into a record; the check of it in `rootOf` is only a second lock). Work outside every project, a chain that cannot be read, a Board
   * that is off and a read that fails are all NO project, so nobody is let in by an answer that is missing.
   */
  const projectKnown = async (session: AgendaContextSession): Promise<string | undefined> => {
    try {
      const root = await rootOf(session);
      if (root === undefined) return undefined;
      const project = await ownProject(root);
      return project === undefined || root === session || (await ownProject(session)) === project ? project : undefined;
    } catch {
      return undefined;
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
    },
    look: async id => {
      const found = ferrets();
      if (found === undefined) throw new Error('the ferrets cannot be read');
      const session = await found.get(id);
      return session === undefined
        ? undefined
        : { background: session.background === true, live: session.live !== false };
    },
    stoppedAt: async id => {
      const found = ferrets();
      if (found === undefined) throw new Error('the ferrets cannot be read');
      const session = await found.get(id);
      if (session === undefined) return (await found.has(id)) ? undefined : FOR_GOOD;
      return session.stoppedAt === undefined ? undefined : new Date(session.stoppedAt).toISOString();
    },
    facts: async id => {
      try {
        const session = await ferrets()?.get(id);
        if (session === undefined) return undefined;
        const project = await projectKnown(session);
        return {
          ended: session.ended === true,
          ...(session.stoppedAt === undefined ? {} : { stoppedAt: session.stoppedAt }),
          ...(project === undefined ? {} : { project }),
          ...(session.parent === undefined ? {} : { parent: session.parent }),
          ...(session.origin === 'warden' ? { warden: true as const } : {}),
        };
      } catch {
        return undefined;
      }
    },
    focus: { focusOf: async id => (await board()?.focusOf(id)) ?? null },
    projectOf: async id => {
      const session = await ferrets()
        ?.get(id)
        .catch(() => undefined);
      return session === undefined ? undefined : await projectKnown(session);
    },
    ferretsOf: async task => (await board()?.ferretsOf?.(task)) ?? [],
    tasksOf: async ferret => await board()?.tasksOf?.(ferret),
    typedIn: async call => await ferrets()?.typedIn?.(call),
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
