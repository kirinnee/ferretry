/**
 * The outbox as a card sees it: which items have an answer still on its way (waiting for the signal, or being sent this
 * moment), and which answers the daemon refused after they were queued. Read from the one outbox of the agenda client.
 */

import type { AgendaId } from '@ferretry/core-asks/contract';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { AgendaOutbox, AgendaOutboxRefusal, AgendaOutboxStanding } from './agenda-outbox.ts';

const NOBODY = (): (() => void) => () => undefined;
const NOTHING: readonly AgendaOutboxStanding[] = [];
const NO_REFUSALS: readonly AgendaOutboxRefusal[] = [];

/** The answers still on their way, oldest first; `[]` with no outbox. */
export const useAgendaOutboxStanding = (outbox: AgendaOutbox | undefined): readonly AgendaOutboxStanding[] => {
  const subscribe = useCallback((listener: () => void) => outbox?.subscribe(listener) ?? NOBODY(), [outbox]);
  const read = useCallback(() => outbox?.snapshot() ?? NOTHING, [outbox]);
  return useSyncExternalStore(subscribe, read, read);
};

/** The answers the daemon refused after they were queued (their cards may be gone), until dismissed. */
export const useAgendaOutboxRefusals = (outbox: AgendaOutbox | undefined): readonly AgendaOutboxRefusal[] => {
  const subscribe = useCallback((listener: () => void) => outbox?.subscribe(listener) ?? NOBODY(), [outbox]);
  const read = useCallback(() => outbox?.refusals() ?? NO_REFUSALS, [outbox]);
  return useSyncExternalStore(subscribe, read, read);
};

export interface OutboxCardStanding {
  /** Items whose answer waits for the signal: "Queued — sends when the signal is back". */
  readonly queued: ReadonlySet<AgendaId>;
  /** Items whose answer is being sent this moment: "Sending…". */
  readonly sending: ReadonlySet<AgendaId>;
  /** Queued items this device could not store: no promise they survive the page. */
  readonly unsaved: ReadonlySet<AgendaId>;
}

/** One ferret's items, split by where their answer stands. */
const outboxCardStanding = (
  standing: readonly AgendaOutboxStanding[],
  daemonId: string,
  ferretId: string,
): OutboxCardStanding => {
  const queued = new Set<AgendaId>();
  const sending = new Set<AgendaId>();
  const unsaved = new Set<AgendaId>();
  for (const entry of standing) {
    if (entry.daemonId !== daemonId || entry.ferretId !== ferretId || entry.itemId === undefined) continue;
    (entry.phase === 'sending' ? sending : queued).add(entry.itemId as AgendaId);
    if (!entry.kept) unsaved.add(entry.itemId as AgendaId);
  }
  return { queued, sending, unsaved };
};

/** The standing of one ferret's cards, stable while that ferret's entries hold still. */
export const useOutboxCardStanding = (
  outbox: AgendaOutbox | undefined,
  daemonId: string,
  ferretId: string,
): OutboxCardStanding => {
  const standing = useAgendaOutboxStanding(outbox);
  return useMemo(() => outboxCardStanding(standing, daemonId, ferretId), [standing, daemonId, ferretId]);
};
