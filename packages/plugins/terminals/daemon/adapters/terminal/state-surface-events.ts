import { SURFACE_EVENTS_KEPT_PER_FERRET, type TerminalsState } from '../../../contract/index.ts';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { RecordedSurfaceEvent, SurfaceEventSink } from '../../lib/agent-tools/types.ts';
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

/**
 * The ferrets whose pane ENDED in this daemon, shared by the events and the panes of one `terminals.json`. A removal
 * and a late event for the same ferret run on one serialization chain, so whichever comes second must not undo the
 * first: an event for an ended ferret is declined (it never brings the ferret's entry back), and a new registration
 * (a start or a resume) lifts it. Memory only: a restart has nothing in flight to race, and the boot prune removes
 * what ended while the daemon was down.
 */
export class EndedPanes {
  readonly #ended = new Set<string>();

  has(ferret: string): boolean {
    return this.#ended.has(ferret);
  }

  mark(ferret: string): void {
    this.#ended.delete(ferret);
    this.#ended.add(ferret);
    const oldest = this.#ended.values().next().value;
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
      // A late event for a pane that ended is declined (the same reference writes nothing): it must not bring it back.
      if (this.ended.has(sessionId)) return document;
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
   * The ferret's pane ended: its registered pane and its ring leave `terminals.json` in ONE write (and its launch
   * scope too when `scope` names it: only a stop that proved every helper gone clears that). Nothing is written when
   * there is nothing to remove. `still` is asked INSIDE the write's chain, so a resume that registered the ferret
   * again first is never undone by a delayed end: a `false` leaves everything where it is.
   */
  async forget(
    ferret: string,
    options: { readonly scope?: string; readonly still?: () => Promise<boolean> } = {},
  ): Promise<void> {
    const updated = await this.state.update(this.file, async current => {
      const document = current ?? EMPTY;
      if (options.still !== undefined && !(await options.still())) return document;
      this.ended.mark(ferret);
      const scopes = document.scopes;
      const dropScope = options.scope !== undefined && scopes?.[options.scope] !== undefined;
      if (document.panes[ferret] === undefined && document.events[ferret] === undefined && !dropScope) return document;
      const { [ferret]: _pane, ...panes } = document.panes;
      const { [ferret]: _ring, ...events } = document.events;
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
   * The boot prune: removes the pane and ring of every ferret whose tmux session `liveSessions` does not list. The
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
      removed = gone.size;
      if (gone.size === 0) return document;
      return {
        ...document,
        panes: Object.fromEntries(Object.entries(document.panes).filter(([ferret]) => !gone.has(ferret))),
        events: Object.fromEntries(Object.entries(document.events).filter(([ferret]) => !gone.has(ferret))),
      };
    });
    if (!updated.ok) throw new Error(updated.error.sentence);
    return removed;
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
