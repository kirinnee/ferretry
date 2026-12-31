import { randomUUID } from 'node:crypto';
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { readWaitList, StateWaitList } from '../adapters/wait-list.ts';
import { sendToLead } from '../lib/lead-teller.ts';
import { OfflineRefusedError } from '../lib/offline-guard.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { WardenWaitList } from '../lib/wait-list-service.ts';
import { scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

/**
 * The answers that PROVE Mailbox kept nothing under the id: each is thrown by a send act before any record is made.
 * `send_refused` is deliberately absent: Mailbox also answers it for an exception it did not classify, including one
 * raised after the passive receipt was appended (disk sync or close), so it proves nothing and the send stays pending.
 */
const KEPT_NOTHING = new Set(['composer_occupied', 'session_launching', 'not_found', 'invalid']);

/** People cases 1, 3 and 5: passive Mailbox receipts only (one message per ferret waited on); never a remedy or an owner notice. */
export default {
  id: 'wait-list',
  register: ({ host, kernel, fleetNow, boundedHold, ladderHeld, currentConfig, conversation, nowMs, late }) => {
    let stopping = (): boolean => true;
    const journal = {
      record: (type: string, data: Readonly<Record<string, unknown>>) => kernel.log.info(type, scalars(data)),
    };
    const waitList = new WardenWaitList({
      offlineNow: async () => (await late.outage?.offlineNow()) ?? false,
      read: async () => await readWaitList(host.board(), await fleetNow()),
      allowed: async () => {
        if (stopping() || kernel.loop?.machineHold?.().shedOptional === true) return false;
        const config = await currentConfig();
        return config.enabled && config.mayActAlone.nudge;
      },
      held: async id => await boundedHold(ladderHeld(id)),
      mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
      send: async (lead, message, sendId) => {
        let refused = false;
        let sent: boolean;
        try {
          sent = await sendToLead(
            {
              journal,
              nudge: async () => {
                const held = stopping() || (await boundedHold(ladderHeld(lead))) !== undefined;
                if ((await late.outage?.offlineNow().catch(() => false)) === true) throw new OfflineRefusedError();
                // A lead the owner chats with: its words wait in `chat-leads.ts`, also while its screen is held.
                if (!stopping() && (await late.chatLeads.take({ lead, message, id: sendId, leadOnly: true }))) return;
                if (held) {
                  // Warden's own refusal, before Mailbox is asked: nothing was sent.
                  refused = true;
                  throw new Error('wait recipient held');
                }
                const sent = await conversation.send(
                  lead as FerretId,
                  { kind: 'warden', delivery: 'live-lead' },
                  { message, sendId, label: 'action' },
                );
                refused = !sent.ok && KEPT_NOTHING.has(sent.error.code);
                if (!sent.ok || sent.value.fate !== 'delivered') throw new Error('wait notice has no passive receipt');
              },
            },
            { sessionId: lead, lead, message, sendId, anomalyKind: 'wait_list' },
          );
        } catch (error) {
          if (error instanceof OfflineRefusedError) return 'offline';
          throw error;
        }
        return sent ? 'sent' : refused ? 'refused' : 'unknown';
      },
      memory: new StateWaitList(kernel.state),
      unled: message => journal.record('warden.wait_list_unled', { message }),
      token: randomUUID,
      nowMs,
    });
    return {
      lifecycleOrder: 5,
      arm: stopped => {
        stopping = stopped;
        return {
          stopTick: kernel.clock.every(milliseconds(30_000), () => {
            if (stopped()) return;
            void waitList
              .look()
              .catch(error => kernel.log.warn('warden.wait_list_unreadable', { error: String(error) }));
          }),
        };
      },
    };
  },
} satisfies WardenFeature;
