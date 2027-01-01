/**
 * THE FLEET THE CHAT PROVES `:agent` AGAINST: this daemon's ferrets (`GET /v1/ferrets`), each as the one rule that
 * addresses a ferret by id or callsign reads it (Ferrets' contract owns that rule), plus the folder each works in, which
 * is what an absolute `@file` path is made relative to.
 *
 * `undefined` means NOT READ YET (or refused): an unread fleet is not a fleet with nobody in it, so nothing is proved from
 * it. The value keeps its identity until a fact the proof reads changes (an id, a callsign, a folder, a ferret going
 * live or dormant), so a status tick never rebuilds the reference surface and re-parses every message.
 *
 * THE NEXT CHAT BEGINS WITH THE LIST THE LAST ONE HAD: a list that comes after the messages are drawn reads every one of them
 * again. So the last one read is kept for as long as the page knows the machine, the first chat of a page takes the one this device
 * holds, and the machine is asked whether it changed, which costs no body when it did not.
 */

import { type AgentAddressCandidate, FerretsChanged, isLiveAgentCandidate } from '@ferretry/core-ferrets/contract';
import { browserListRefreshEnvironment, ListRefresh } from '@ferretry/app';
import { type HeldReadClient, heldRead, isGrantRefusal, peekHeld, type PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { z } from 'zod';

export interface ChatFleet {
  readonly candidates: readonly AgentAddressCandidate[];
  /** Ferret id to the folder it works in. */
  readonly folders: ReadonlyMap<string, string>;
}

/** The only fields the proof reads; a row of another shape is left out, never trusted. */
const RowSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().min(1),
  state: z.string(),
  /** Absent for a ferret on a linked machine: no file of its is read from here. */
  folder: z.string().optional(),
});

/** The fleet a list answer describes, or `undefined` when the answer is not a list. */
export const chatFleetOf = (body: unknown): ChatFleet | undefined => {
  if (!Array.isArray(body)) return undefined;
  const rows = body.flatMap(row => {
    const parsed = RowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
  return {
    candidates: rows.map(row => ({ id: row.id, name: row.name, status: row.state })),
    folders: new Map(rows.flatMap(row => (row.folder === undefined ? [] : [[row.id, row.folder] as const]))),
  };
};

/**
 * A key over exactly the facts the proof reads: equal keys mean the surface need not be rebuilt. The proof reads a
 * ferret's LIVENESS (`isLiveAgentCandidate`), never its raw state, so working <-> idle on any ferret moves nothing.
 */
export const chatFleetKey = (fleet: ChatFleet | undefined): string =>
  fleet === undefined
    ? ''
    : JSON.stringify(fleet.candidates.map(c => [c.id, c.name, isLiveAgentCandidate(c)])) +
      JSON.stringify([...fleet.folders]);

const FERRETS_ROUTE = 'GET /v1/ferrets';

interface Known {
  readonly key: string;
  readonly fleet: ChatFleet | undefined;
}
const NOTHING: Known = { key: '', fleet: undefined };

/** The last list read of each machine; its client is one object for as long as the page holds the machine. */
const lastKnown = new WeakMap<object, Known>();

/** How soon a change is read again: quick enough to feel live, slow enough that a burst is one read. */
const REFRESH_MIN_MS = 1_000;

export const useChatFleet = (
  client: HeldReadClient & Partial<Pick<PluginClient, 'subscribe'>>,
): ChatFleet | undefined => {
  const [held, setHeld] = useState<Known>(() => lastKnown.get(client) ?? NOTHING);
  useEffect(() => {
    let live = true;
    const show = (fleet: ChatFleet | undefined): void => {
      const key = chatFleetKey(fleet);
      const was = lastKnown.get(client) ?? NOTHING;
      const now = was.key === key ? was : { key, fleet };
      lastKnown.set(client, now);
      if (live) setHeld(now);
    };
    if (!lastKnown.has(client))
      void peekHeld(client, FERRETS_ROUTE).then(kept => {
        // The machine may have answered first.
        if (kept !== undefined && !lastKnown.has(client)) show(chatFleetOf(kept.body));
      });
    const refresh = new ListRefresh(
      async () => {
        try {
          show(chatFleetOf((await heldRead(client, FERRETS_ROUTE)).body));
        } catch (failure) {
          // A device that may not read the list any more keeps nothing of it.
          if (isGrantRefusal(failure)) show(undefined);
          throw failure;
        }
      },
      browserListRefreshEnvironment,
      REFRESH_MIN_MS,
    );
    void refresh.request().catch(() => undefined);
    const stop = client.subscribe?.(FerretsChanged, () => void refresh.invalidate().catch(() => undefined));
    return () => {
      live = false;
      stop?.();
      refresh.stop();
    };
  }, [client]);
  return held.fleet;
};
