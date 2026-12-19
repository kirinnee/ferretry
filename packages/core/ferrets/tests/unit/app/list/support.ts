/**
 * A scripted daemon for the list suites: the ferrets it holds, the events it can announce, the reads it was asked for,
 * and a way to make the next read fail or wait.
 */
import type { HeldStore } from '@ferretry/kernel/manifest';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import { FerretsChanged, type FerretSummary } from '../../../../contract/index.ts';
import { ferretSummary } from '../header/support.ts';

/** A ferret as the list reads it, with any field a test names changed (instants and ids as the plain text a daemon sends). */
export const summary = (id: string, over: Readonly<Record<string, unknown>> = {}): FerretSummary =>
  ferretSummary(id, over as Partial<FerretSummary>);

type Listener = (payload: { ferret: string; generation: number; state?: string; gone?: true }) => void;

export interface ListDaemon {
  readonly client: LiveFerretsClient;
  ferrets: readonly FerretSummary[];
  reads: number;
  /** What each plain read sent besides its route: `{ quiet: false }` for a press, nothing for the page's own. */
  readonly inits: unknown[];
  /** A refusal for the next reads, or `undefined` for none. */
  failWith: Error | undefined;
  /** When set, each read waits for this promise before answering. */
  hold: Promise<void> | undefined;
  readonly announce: (ferret: string, gone?: true) => void;
  readonly listeners: Set<Listener>;
}

export const listDaemon = (
  ferrets: readonly FerretSummary[],
  options: { conditional?: boolean; store?: HeldStore } = {},
): ListDaemon => {
  const listeners = new Set<Listener>();
  const daemon: ListDaemon = {
    ferrets,
    reads: 0,
    inits: [],
    failWith: undefined,
    hold: undefined,
    listeners,
    announce: (ferret, gone) => {
      for (const listener of listeners) listener({ ferret, generation: 1, ...(gone === true ? { gone } : {}) });
    },
    client: {
      call: (async (route: string, init?: unknown) => {
        if (route !== 'GET /v1/ferrets') throw new Error(`no route ${route}`);
        daemon.reads += 1;
        daemon.inits.push(init);
        await daemon.hold;
        if (daemon.failWith !== undefined) throw daemon.failWith;
        return daemon.ferrets;
      }) as LiveFerretsClient['call'],
      subscribe: ((event: { name: string }, listener: Listener) => {
        if (event.name !== FerretsChanged.name) throw new Error(`unexpected event ${event.name}`);
        listeners.add(listener);
        return () => listeners.delete(listener);
      }) as never,
    },
  };
  if (options.conditional === true || options.store !== undefined)
    (daemon.client as { conditional?: LiveFerretsClient['conditional'] }).conditional = async (_key, _params, init) => {
      daemon.reads += 1;
      await daemon.hold;
      if (daemon.failWith !== undefined) throw daemon.failWith;
      // The tag names the list served: the same list again is a 304, as the daemon answers it.
      const etag = `"${JSON.stringify(daemon.ferrets)}"`;
      return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body: daemon.ferrets };
    };
  if (options.store !== undefined)
    Object.assign(daemon.client, { heldStore: options.store, keeps: (route: string) => route === 'GET /v1/ferrets' });
  return daemon;
};
