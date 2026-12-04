/**
 * Refusals whose task the reader is not looking at: said once, until they dismiss them. Two kinds: an answer the daemon
 * refused when it was sent (the receipts), and a RETRIED answer the daemon took and then refused again, which only the
 * next board read says (`item.undelivered`). Each refusal of a task is said once however many sends it came from.
 */

import { X } from 'lucide-react';
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { AgendaInbox } from '../../hooks/use-agenda-inbox.ts';
import { useAgendaOutboxRefusals, useAgendaOutboxStanding } from '../outbox/use-agenda-outbox.ts';
import { QUEUED_WORDS, UNSAVED_WORDS } from './agenda-delivery.tsx';
import { undeliveredAction } from '../../lib/agenda-answers.ts';
import { actionSentence } from '../../lib/agenda-inbox.ts';
import {
  refusedAgain,
  type RetriedAnswer,
  type RetriedAnswers,
  withoutSettledRetries,
  withRetriesOf,
} from '../../lib/refused-again.ts';
import { ASK_REFERENCE_SIGIL, type AgendaListSnapshot } from '@ferretry/core-asks/contract';
import { daemonSessionKey } from '../../shell.ts';
import type { DaemonAgendaSnapshot } from '../../lib/agenda-store.ts';

interface Refusal {
  /** Unique among the refusals drawn: the task and the reason, never the send. */
  readonly id: string;
  readonly said: string;
  readonly dismissLabel: string;
  readonly dismiss: () => void;
}

const NO_RETRIES: RetriedAnswers = new Map();
const NO_BOARDS: DaemonAgendaSnapshot = { snapshots: new Map(), counts: new Map(), statuses: new Map() };
const NEVER = (): (() => void) => () => undefined; // an inbox with no client has no board to hear from

/** The daemon says it still holds this answer, or has handed it over and not yet seen it arrive. */
const heldOn = (snapshot: AgendaListSnapshot | undefined, id: string): boolean =>
  snapshot?.replies?.pending.includes(id) === true || snapshot?.delivery?.sending.includes(id) === true;

/**
 * `shown` names the tasks whose own view already says their refusal; absent, that is every task still on the list. An
 * opened deck shows ONE task, so a refusal of another is said here, not only on a card the reader may never reopen.
 */
export function OrphanedFailures({
  inbox,
  shown,
}: {
  readonly inbox: AgendaInbox;
  readonly shown?: readonly string[];
}) {
  const [retried, setRetried] = useState<RetriedAnswers>(NO_RETRIES);
  const outbox = inbox.agendaClient?.outbox;
  const standing = useAgendaOutboxStanding(outbox);
  const outboxRefusals = useAgendaOutboxRefusals(outbox);
  const store = inbox.agendaClient?.store;
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? NEVER(), [store]);
  const readBoards = useCallback(() => store?.getSnapshot() ?? NO_BOARDS, [store]);
  const boards = useSyncExternalStore(subscribe, readBoards, readBoards);
  // The daemon's own board is what says a retry is still held or on its way: the deck lists it no more either way.
  const holding = ({ daemonId, sessionId, id }: RetriedAnswer): boolean =>
    heldOn(boards.snapshots.get(daemonSessionKey({ daemonId, sessionId })), id);
  const onDeck = new Set(shown ?? inbox.cards.map(card => card.key));
  const { deferredState } = inbox;
  const tracked = withoutSettledRetries(
    withRetriesOf(retried, deferredState),
    inbox.cards,
    onDeck,
    deferredState,
    holding,
  );
  if (tracked !== retried) setRetried(tracked);

  // An answer given again is held or on its way: it, not the refusal before it, is what the reader is waiting on.
  const answering = new Set([...deferredState.pending, ...deferredState.sending].map(entry => entry.key));
  const refusals = new Map<string, Refusal>();
  for (const failure of deferredState.failed) {
    if (onDeck.has(failure.key) || answering.has(failure.key)) continue;
    const id = `${failure.key}\u0000${failure.message}`;
    if (refusals.has(id)) continue;
    const sentence = actionSentence(failure.action, failure.card.item.id);
    refusals.set(id, {
      id,
      said: `Not sent — ${sentence}: ${failure.message}`,
      dismissLabel: `Dismiss: ${sentence} was not sent`,
      dismiss: () => inbox.deferred.clearFailure(failure.key),
    });
  }
  for (const card of refusedAgain(tracked, inbox.cards, onDeck)) {
    const { undelivered } = card.item;
    if (undelivered === undefined || answering.has(card.key)) continue;
    const id = `${card.key}\u0000${undelivered.reason}`;
    if (refusals.has(id)) continue;
    const sentence = actionSentence(undeliveredAction(undelivered.reply), card.item.id);
    refusals.set(id, {
      id,
      said: `Not sent — ${sentence}: ${undelivered.reason}`,
      dismissLabel: `Dismiss: ${sentence} was not sent`,
      dismiss: () =>
        setRetried(known => {
          const next = new Map(known);
          next.delete(card.key);
          return next;
        }),
    });
  }
  // An answer the daemon refused after it was queued, with its card long gone (the page was reloaded meanwhile).
  for (const refusal of outboxRefusals) {
    const sentence =
      refusal.itemId === undefined ? 'Your answer' : `Your answer to ${ASK_REFERENCE_SIGIL}${refusal.itemId}`;
    refusals.set(`${refusal.id}`, {
      id: refusal.id,
      said: `Not sent — ${sentence}: ${refusal.message}`,
      dismissLabel: `Dismiss: ${sentence} was not sent`,
      dismiss: () => outbox?.dismissRefusal(refusal.id),
    });
  }
  const waiting = standing.filter(entry => entry.phase === 'queued');
  if (refusals.size === 0 && waiting.length === 0) return null;
  return (
    <>
      {waiting.length === 0 ? null : (
        <ul className="fy-attn-inbox__failures" data-agenda-queued="">
          {waiting.map(entry => (
            <li className="fy-attn-inbox__failure" data-agenda-delivery="queued" key={entry.id} role="status">
              <span className="min-w-0 flex-1">
                {entry.kept ? QUEUED_WORDS : UNSAVED_WORDS}
                {entry.itemId === undefined ? '' : `: your answer to ${ASK_REFERENCE_SIGIL}${entry.itemId}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {refusals.size === 0 ? null : (
        <ul className="fy-attn-inbox__failures" data-agenda-failures="">
          {[...refusals.values()].map(refusal => (
            <li className="fy-attn-inbox__failure" key={refusal.id} role="alert">
              <span className="min-w-0 flex-1">{refusal.said}</span>
              <button
                aria-label={refusal.dismissLabel}
                className="kt-btn kt-btn--sm"
                data-variant="ghost"
                onClick={refusal.dismiss}
                type="button"
              >
                <X aria-hidden="true" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
