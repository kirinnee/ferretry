/**
 * THE ANSWERS THIS DEVICE GIVES (G1): one outbox, one store, one sender. An answer is hidden from every list at once (the
 * optimistic part), kept on this device under its request id, sent through the daemon's existing answer route, and shown as
 * "Sent" when the daemon has it. A refusal puts the ask back where it was, with the daemon's own words.
 *
 * Exactly once is the outbox's and the daemon's: the request id is minted ONCE per answer, every resend carries it, and the
 * daemon answers a repeat from its first result.
 */

import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import {
  AgendaOutbox,
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  type AgendaOutboxOptions,
  MAY_HAVE_APPLIED,
  MemoryAgendaOutboxBackend,
  SETTLED_ELSEWHERE,
} from '../features/outbox/agenda-outbox.ts';
import { forgetKept } from '../hooks/use-kept.ts';
import { olderFormKeptKey } from './older-form.ts';
import { browserAgendaOutboxBackend } from '../features/outbox/agenda-outbox-storage.ts';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall, requestIdHeaders } from './agenda-call.ts';
import { type AnswerBody, boardOf, carriesWords } from './ask-answer.ts';
import type { AskStore } from './ask-store.ts';
import type { DaemonId } from './machine.ts';
import { MACHINE_AGENDA_ACT, SESSION_AGENDA_ACT } from './agenda-wire.ts';

/** How an answer ended for the screen that gave it. */
export type AnswerOutcome = 'sent' | 'maybe';

export class AgendaAnswers {
  readonly outbox: AgendaOutbox;

  constructor(
    private readonly store: AskStore,
    private readonly clientFor: (daemon: DaemonId) => AgendaCall,
    private readonly answered: (daemon: DaemonId) => void,
    options: Partial<Omit<AgendaOutboxOptions, 'resolve' | 'onAcknowledged'>> & {
      readonly backend?: AgendaOutboxBackend;
    } = {},
  ) {
    this.outbox = new AgendaOutbox({
      ...options,
      // No IndexedDB: the answer still goes out from this page, but nothing is kept (the card says so).
      backend: options.backend ?? browserAgendaOutboxBackend() ?? new MemoryAgendaOutboxBackend(false),
      resolve: () => ({
        send: (entry, signal) => this.#send(entry, signal),
      }),
      // An answer queued before a reload reaches the daemon with nobody waiting: the lists are read again.
      onAcknowledged: (entry, answer) => {
        this.answered(entry.daemonId as DaemonId);
        // The daemon took an answer queued before a reload: the picks of an OLDER form that went with it are not "unsent" any more. When nobody
        // knows (it may have applied), or another device answered first, they stay: they were never the answer that counts.
        if (
          entry.itemId !== undefined &&
          answer !== undefined &&
          answer !== SETTLED_ELSEWHERE &&
          answer !== MAY_HAVE_APPLIED
        )
          forgetKept(this.store, olderFormKeptKey(entry.daemonId, entry.itemId));
      },
    });
  }

  #send(entry: AgendaOutboxEntry, signal?: AbortSignal): Promise<unknown> {
    const client = this.clientFor(entry.daemonId as DaemonId);
    const headers = requestIdHeaders(entry.id);
    return entry.ferretId === MACHINE_AGENDA_ID
      ? agendaCall(client, MACHINE_AGENDA_ACT, { body: entry.request.body, headers, signal })
      : agendaCall(client, SESSION_AGENDA_ACT, {
          params: { ferretId: entry.ferretId },
          body: entry.request.body,
          headers,
          signal,
        });
  }

  /**
   * Gives one answer. The ask leaves every list now; this resolves when the daemon has it (`sent`, or `maybe` when it says it
   * may have applied it), and rejects with the daemon's words when it refused (the ask is back in its lists by then).
   */
  async give(
    daemon: DaemonId,
    ask: Pick<AskRow, 'id' | 'from' | 'about'> & Partial<AskRow>,
    body: AnswerBody,
    /** Through the machine's own owner route: the owner's act on an item the ferret's own route may not touch (an agenda object's Undo). */
    viaMachine = false,
  ): Promise<AnswerOutcome> {
    // A secret prompt takes no words here: refused before it is hidden, sent or stored (the outbox keeps every body it is given).
    if (ask.type === 'input' && carriesWords(body))
      throw new Error('Answer this in its input form: a value is never sent as an ordinary answer.');
    const hides = body.action !== 'unsnooze';
    if (hides) this.store.settle(daemon, ask.id);
    try {
      const sent = await this.outbox.submit({
        daemonId: daemon,
        ferretId: viaMachine ? MACHINE_AGENDA_ID : boardOf(ask),
        itemId: ask.id,
        request: { route: 'act', body },
      });
      const answer = await sent.settled;
      this.store.confirm(daemon, ask.id);
      this.answered(daemon);
      return answer === MAY_HAVE_APPLIED || answer === SETTLED_ELSEWHERE ? 'maybe' : 'sent';
    } catch (failure) {
      this.store.confirm(daemon, ask.id);
      if (hides && isRow(ask)) this.store.restore(daemon, ask.id, ask);
      else this.answered(daemon);
      throw failure;
    }
  }
}

const isRow = (ask: Partial<AskRow>): ask is AskRow => ask.title !== undefined && ask.type !== undefined;
