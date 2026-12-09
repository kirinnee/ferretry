/**
 * A DEVICE AND A DAEMON FOR THE HELD ROLL-UP. The daemon serves the roll-up in pages, each tagged by a digest of its JSON
 * and answered `304` to a request that names that tag; the device is the sealed store that outlives a page. `client()` is a
 * new page load: a new client over the same store, so what one page held the next can draw before the daemon answers.
 */

import { createHash } from 'node:crypto';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';

export interface HeldWorld {
  readonly store: ReturnType<typeof memoryHeldStore>;
  readonly daemon: {
    /** The pages by `after` (`''` is the first). */
    pages: Record<string, unknown>;
    /** Every request that reached the daemon. */
    readonly asked: { route: string; after: string | undefined; ifNoneMatch: string | undefined }[];
    /** While set, the daemon never answers. */
    hang: boolean;
    /** While set, the daemon refuses with this status. */
    refuse: number | undefined;
  };
  /** A new page load's client over the device's store. */
  readonly client: () => AgendaCall;
}

const tagOf = (value: unknown): string => `"${createHash('sha256').update(JSON.stringify(value)).digest('base64url')}"`;

export const heldWorld = (pages: Record<string, unknown>, now: () => number = () => 1_000): HeldWorld => {
  const store = memoryHeldStore({ now });
  const daemon: HeldWorld['daemon'] = { pages, asked: [], hang: false, refuse: undefined };
  const client = (): AgendaCall => ({
    call: (async () => {
      throw new Error('a held read goes through conditional');
    }) as AgendaCall['call'],
    heldStore: store,
    keeps: () => true,
    conditional: (async (
      route: string,
      _params: unknown,
      init?: { ifNoneMatch?: string; query?: Record<string, string> },
    ) => {
      const after = init?.query?.after;
      daemon.asked.push({ route, after, ifNoneMatch: init?.ifNoneMatch });
      if (route !== 'GET /v1/agenda/open') throw Object.assign(new Error('not served here'), { status: 404 });
      if (daemon.hang) return await new Promise(() => undefined);
      if (daemon.refuse !== undefined)
        throw Object.assign(new Error('refused'), { status: daemon.refuse, code: 'refused' });
      const body = daemon.pages[after ?? ''];
      const etag = tagOf(body);
      return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body };
    }) as AgendaCall['conditional'],
  });
  return { store, daemon, client };
};
