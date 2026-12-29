import { SURFACE_EVENTS_KEPT_PER_FERRET, type TerminalsState } from '../../../contract/index.ts';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { RecordedSurfaceEvent, SurfaceEventSink } from '../../lib/agent-tools/types.ts';
import { SURFACE_EVENT_TYPES } from '../../../contract/index.ts';
import type { RegisteredTerminalPane } from '../../lib/session/attach/identity.ts';
import { scopeBelongsTo } from '../tmux/pane-process-host.ts';

/** Terminals' own `terminals.json` (`TerminalsStateSchema`, format 1). */
export type TerminalsStateFile = StateFileDef<'terminals', TerminalsState>;

/**
 * The control changes (`surface.*`), kept in Terminals' own `terminals.json` (today they rode the session's journal):
 * a takeover or a hand-over outlives a daemon restart. Each event is parsed again on replay (`SurfaceControl`), so a
 * damaged entry is skipped rather than believed. At most {@link KEPT_PER_FERRET} per ferret: the newest decide.
 */
const KEPT_PER_FERRET = SURFACE_EVENTS_KEPT_PER_FERRET;

const EMPTY: TerminalsState = { panes: {}, events: {} };

/** How many ended ferrets one daemon remembers: the oldest are forgotten first (a ferret that ended long ago sends no more). */
const ENDED_KEPT = 4_096;

/** What a replay reads: every record but the driving markers, which lapse on their own and are never replayed. */
const REPLAYED = (event: { readonly type: string }): boolean => event.type !== SURFACE_EVENT_TYPES.driving;

type Rings = TerminalsState['events'];

/** The rings without `ferret`'s: the same reference when it had none. */
function withoutRing(events: Rings, ferret: string): Rings {
  if (events[ferret] === undefined) return events;
  const { [ferret]: _ring, ...rest } = events;
  return rest;
}

/**
 * The rings with `ferret`'s ring compacted to what a replay would read the same: its driving markers go, and an empty
 * ring leaves its key. The same reference when nothing goes.
 */
function compacted(events: Rings, ferret: string): Rings {
  const ring = events[ferret];
  if (ring === undefined) return events;
  const kept = ring.filter(REPLAYED);
  if (kept.length === ring.length) return events;
  return kept.length === 0 ? withoutRing(events, ferret) : { ...events, [ferret]: kept };
}

/**
 * The ferrets whose pane ENDED in this daemon, shared by the events and the panes of one `terminals.json`. A removal
 * and a late event for the same ferret run on one serialization chain, so whichever comes second must not undo the
 * first. A ferret that only STOPPED declines its driving markers (an ended agent cannot drive) but still takes a
 * person's takeover, hand-back and hand-over, which a restart replays; one that WENT AWAY declines every event, so
 * its ring never comes back. A new registration (a start or a resume) lifts either. Memory only: a restart has nothing
 * in flight to race, and the boot prune removes what ended while the daemon was down.
 */
export class EndedPanes {
  readonly #ended = new Map<string, 'stopped' | 'gone'>();

  /** Whether an event of `type` for `ferret` is declined. */
  declines(ferret: string, type: string): boolean {
    const how = this.#ended.get(ferret);
    return how === 'gone' || (how === 'stopped' && type === SURFACE_EVENT_TYPES.driving);
  }

  mark(ferret: string, how: 'stopped' | 'gone'): void {
    this.#ended.delete(ferret);
    this.#ended.set(ferret, how);
    const oldest = this.#ended.keys().next().value;
    if (this.#ended.size > ENDED_KEPT && oldest !== undefined) this.#ended.delete(oldest);
  }

  revive(ferret: string): void {
    this.#ended.delete(ferret);
  }
}

export class StateSurfaceEvents implements SurfaceEventSink {
  constructor(
    private readonly state: StatePort,
    private readonly file: TerminalsStateFile,
    private readonly ended: EndedPanes = new EndedPanes(),
  ) {}

  async publish(sessionId: string, type: string, data: unknown): Promise<void> {
    const updated = await this.state.update(this.file, current => {
      const document = current ?? EMPTY;
      // A late event the ended ferret can no longer send is declined (the same reference writes nothing).
      if (this.ended.declines(sessionId, type)) return document;
      const kept = [...(document.events[sessionId] ?? []), { type, data }].slice(-KEPT_PER_FERRET);
      return { ...document, events: { ...document.events, [sessionId]: kept } };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
  }

  async history(sessionId: string): Promise<readonly RecordedSurfaceEvent[]> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    return (read.value ?? EMPTY).events[sessionId] ?? [];
  }
}

/**
 * Each ferret's registered pane, as today's durable terminal pane registration kept it, in `terminals.json`: the tmux
 * runner records the pane it started or adopted, and the processes, console, attach and limits routes read it back
 * after a daemon restart. The whole incarnation is kept, and every reader proves it again before acting on it.
 */
export class StateTerminalPanes {
  constructor(
    private readonly state: StatePort,
    private readonly file: TerminalsStateFile,
    private readonly ended: EndedPanes = new EndedPanes(),
  ) {}

  async register(ferret: string, pane: RegisteredTerminalPane): Promise<void> {
    const updated = await this.state.update(this.file, current => {
      const document = current ?? EMPTY;
      this.ended.revive(ferret);
      return { ...document, panes: { ...document.panes, [ferret]: { ...pane } } };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
  }

  /**
   * The ferret's pane ended: its registered pane leaves `terminals.json` and its ring is compacted (the driving
   * markers go, the control history a restart replays stays) in ONE write; `ring: 'drop'` (a ferret that went away
   * for good) removes the ring whole. Its launch scope goes too when `scope` names it: only a stop that proved every
   * helper gone clears that. Nothing is written when there is nothing to remove. `still` is asked INSIDE the write's chain, so a resume that registered the ferret
   * again first is never undone by a delayed end: a `false` leaves everything where it is.
   */
  async forget(
    ferret: string,
    options: { readonly scope?: string; readonly still?: () => Promise<boolean>; readonly ring?: 'drop' } = {},
  ): Promise<void> {
    const updated = await this.state.update(this.file, async current => {
      const document = current ?? EMPTY;
      if (options.still !== undefined && !(await options.still())) return document;
      this.ended.mark(ferret, options.ring === 'drop' ? 'gone' : 'stopped');
      const scopes = document.scopes;
      const dropScope = options.scope !== undefined && scopes?.[options.scope] !== undefined;
      const events =
        options.ring === 'drop' ? withoutRing(document.events, ferret) : compacted(document.events, ferret);
      if (document.panes[ferret] === undefined && events === document.events && !dropScope) return document;
      const { [ferret]: _pane, ...panes } = document.panes;
      const { [options.scope ?? '']: _scope, ...keptScopes } = scopes ?? {};
      return {
        ...document,
        panes,
        events,
        ...(scopes === undefined ? {} : { scopes: dropScope ? keptScopes : scopes }),
      };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
  }

  /**
   * The boot prune: removes the pane and compacts the ring (the control history stays) of every ferret whose tmux
   * session `liveSessions` does not list. The
   * document is read BEFORE tmux is asked and only what it held is removed, and only while its pane is still the one
   * that was read: a ferret registered again while tmux was being asked is never taken. `liveSessions` answering
   * `undefined` (tmux could not say) removes nothing. Answers how many ferrets it removed.
   */
  async pruneUnlisted(
    liveSessions: () => Promise<ReadonlySet<string> | undefined>,
    sessionOf: (ferret: string) => string,
  ): Promise<number> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    const seen = read.value ?? EMPTY;
    if (Object.keys(seen.panes).length + Object.keys(seen.events).length === 0) return 0;
    const live = await liveSessions();
    if (live === undefined) return 0;
    const candidates = [...new Set([...Object.keys(seen.panes), ...Object.keys(seen.events)])]
      .filter(ferret => !live.has(seen.panes[ferret]?.tmuxSession ?? sessionOf(ferret)))
      .map(ferret => ({ ferret, pane: JSON.stringify(seen.panes[ferret]) }));
    if (candidates.length === 0) return 0;
    let removed = 0;
    const updated = await this.state.update(this.file, current => {
      const document = current ?? EMPTY;
      const gone = new Set(
        candidates.filter(c => JSON.stringify(document.panes[c.ferret]) === c.pane).map(c => c.ferret),
      );
      const events = [...gone].reduce(compacted, document.events);
      const dropped = [...gone].filter(
        ferret => document.panes[ferret] !== undefined || events[ferret] !== document.events[ferret],
      );
      removed = dropped.length;
      if (removed === 0) return document;
      return {
        ...document,
        panes: Object.fromEntries(Object.entries(document.panes).filter(([ferret]) => !gone.has(ferret))),
        events,
      };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
    return removed;
  }

  /** The ferrets `terminals.json` still names, by their control history or (as `sessionOf` names it) their launch scope, with no pane registered. */
  async withoutPane(sessionOf: (ferret: string) => string): Promise<readonly string[]> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    const { panes, events, scopes } = read.value ?? EMPTY;
    const prefix = sessionOf('');
    const scoped = Object.keys(scopes ?? {}).filter(name => name.startsWith(prefix));
    return [...new Set([...Object.keys(events), ...scoped.map(name => name.slice(prefix.length))])].filter(
      ferret => panes[ferret] === undefined,
    );
  }

  async of(ferret: string): Promise<RegisteredTerminalPane | undefined> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    return (read.value ?? EMPTY).panes[ferret];
  }

  async scopeOf(ferret: string): Promise<string | undefined> {
    const read = await this.state.read(this.file);
    if (!read.ok) throw new Error(read.error.sentence);
    const scope = read.value?.scopes?.[ferret];
    return scope !== undefined && ferret.startsWith('fy-') && scopeBelongsTo(scope, ferret.slice(3))
      ? scope
      : undefined;
  }

  async recordScope(ferret: string, scope: string | undefined): Promise<void> {
    const updated = await this.state.update(this.file, current => {
      const document = current ?? EMPTY;
      const scopes = { ...document.scopes };
      if (scope === undefined) delete scopes[ferret];
      else scopes[ferret] = scope;
      return { ...document, scopes };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
  }
}
