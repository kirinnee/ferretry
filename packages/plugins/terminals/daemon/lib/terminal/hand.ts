import { parseTerminalName, type TerminalHand } from '@ferretry/core-ferrets/contract';
import {
  type JobStartedBy,
  SURFACE_EVENT_TYPES,
  type SurfaceControlView,
  SurfaceHandbackSchema,
  SurfaceHandedSchema,
  SurfaceOpenedSchema,
  type SurfaceOpener,
  SurfaceTakeoverSchema,
} from '../../../contract/index.ts';

/** What is known of a terminal by itself: who opened it, and whether it still runs. */
export interface KnownTerminal {
  readonly live: boolean;
  readonly openedBy?: SurfaceOpener;
}

interface HandPorts {
  /** The terminal now, or as it was when it ended; `undefined` for one this daemon never saw. */
  readonly terminal: (owner: string, id: string) => Promise<KnownTerminal | undefined>;
  /** Who started this job, for as long as it is kept; nobody can take a job over. */
  readonly job: (owner: string, id: string) => Promise<JobStartedBy | undefined>;
  /** Who holds the ferret's surfaces now. */
  readonly view: (owner: string) => Promise<Pick<SurfaceControlView, 'takeovers' | 'handed'>>;
  /** What was written down of them, oldest first: it outlives the terminal. */
  readonly history: (owner: string) => Promise<readonly { readonly type: string; readonly data: unknown }[]>;
}

const PERSON: TerminalHand = { by: 'person' };

/** The last hand the record names: who opened it or was handed it, unless a person took it over and did not give it back. */
function lastHand(
  owner: string,
  id: string,
  opener: TerminalHand | undefined,
  history: readonly { readonly type: string; readonly data: unknown }[],
): TerminalHand | undefined {
  let of = opener;
  let taken = false;
  for (const { type, data } of history) {
    if (type === SURFACE_EVENT_TYPES.opened) {
      const opened = SurfaceOpenedSchema.safeParse(data);
      if (opened.success && opened.data.id === id) of = { by: 'ferret', ferret: opened.data.agentSessionId };
    } else if (type === SURFACE_EVENT_TYPES.handed) {
      const handed = SurfaceHandedSchema.safeParse(data);
      if (handed.success && handed.data.id === id) of = { by: 'ferret', ferret: owner };
    } else if (type === SURFACE_EVENT_TYPES.takeover) {
      const takeover = SurfaceTakeoverSchema.safeParse(data);
      if (takeover.success && takeover.data.id === id) taken = true;
    } else if (type === SURFACE_EVENT_TYPES.handback) {
      const handback = SurfaceHandbackSchema.safeParse(data);
      if (handback.success && handback.data.id === id) taken = false;
    }
  }
  return taken ? PERSON : of;
}

/**
 * Whose hand the terminal of this name is in. A job's is whoever started it, always. A ferret's: it opened it, or a person handed it over. A person's: they opened it, or they took it
 * over and did not give it back. One that is gone is in its last known hand, so a start that outlives its terminal changes nothing. `undefined`
 * when nobody knows: the name is none of ours, or the terminal ended before this daemon started and nothing was written of it.
 */
export async function handOfTerminal(ports: HandPorts, name: string): Promise<TerminalHand | undefined> {
  const named = parseTerminalName(name);
  if (named === undefined) return undefined;
  const { owner, id } = named;
  if (named.job) {
    const startedBy = await ports.job(owner, id);
    if (startedBy === undefined) return undefined;
    return startedBy.by === 'agent' ? { by: 'ferret', ferret: startedBy.sessionId } : PERSON;
  }
  const terminal = await ports.terminal(owner, id);
  const opener: TerminalHand | undefined =
    terminal === undefined
      ? undefined
      : terminal.openedBy?.by === 'agent'
        ? { by: 'ferret', ferret: terminal.openedBy.sessionId }
        : PERSON;
  if (terminal?.live !== true) return lastHand(owner, id, opener, await ports.history(owner));
  const { takeovers, handed } = await ports.view(owner);
  const isIt = (surface: { readonly surface: string; readonly id: string }): boolean =>
    surface.surface === 'terminal' && surface.id === id;
  if (takeovers.some(isIt)) return PERSON;
  return handed.some(isIt) ? { by: 'ferret', ferret: owner } : opener;
}
