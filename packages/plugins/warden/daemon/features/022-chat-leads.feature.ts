import { randomUUID } from 'node:crypto';
import { milliseconds } from '@ferretry/std';
import { ferretInTitle, NOTICE_LINE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateMachineMembers, StateWardenStateStore } from '../adapters/index.ts';
import { ChatLeads, chatLeadMessage, wordFate } from '../lib/chat-leads.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { clipAtWord } from '../lib/protocol.ts';
import { hangsNow, leadSent } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the words that wait are looked at. A look with nothing waiting is one read of the state. */
const LOOK_MS = 10_000;

/** What the Warden tells a lead the owner chats with: one ordinary message for all that came within a minute (`lib/chat-leads.ts`). */
export default {
  id: 'chat-leads',
  register: ({ host, kernel, ferrets, conversation, agenda, fleetNow, currentConfig, nowMs, late }) => {
    const passive = async (lead: string, message: string, sendId: string): Promise<void> => {
      if (host.accounts?.()?.ownerHold?.(lead) !== false)
        throw new Error('lead surface held or hold check unavailable');
      const sent = await conversation.send(
        lead as FerretId,
        { kind: 'warden', delivery: 'live-lead' },
        { message, sendId, label: 'action' },
      );
      if (!sent.ok || sent.value.fate !== 'delivered') throw new Error('no confirmed passive inbox receipt');
    };
    const state = new StateWardenStateStore(kernel.state);
    const chatLeads = new ChatLeads({
      offline: async () => (await late.outage?.offlineNow().catch(() => false)) === true,
      wardenOn: async () => (await currentConfig()).enabled,
      fleet: fleetNow,
      rosterWhole: async () => (await ferrets.rosterComplete?.()) === true,
      held: lead => host.accounts?.()?.ownerHold?.(lead),
      send: async (lead, message, sendId) => {
        if (late.outage?.offlineKnown() === true) return 'no';
        // Ordinary, so it starts a turn. Mailbox answers a repeat of the id with what became of the first.
        const sent = await conversation.send(
          lead as FerretId,
          { kind: 'warden' },
          { message, sendId, label: 'action' },
        );
        if (sent.ok) return wordFate(sent.value.fate, sent.value.waitReason);
        if (sent.error.code === 'composer_occupied') return 'his';
        const asks = await ferrets.prompt?.(lead as FerretId).catch(() => undefined);
        return asks?.turnState === 'needs-input' ? 'his' : 'no';
      },
      passive,
      owner: async (lead, words, id) => {
        const name = (await fleetNow()).find(session => session.config.id === lead)?.config.teammate;
        const { write } = await agenda.noticeOutcome(lead, {
          sourceRef: `warden-chat-lead.${id.slice(-16)}`,
          subject: clipAtWord(`${ferretInTitle(name)} did not hear the Warden`, 50),
          why: clipAtWord((words[0] ?? '').split('\n')[0] ?? '', NOTICE_LINE_LENGTH),
          context: chatLeadMessage(words),
          howToResolve: 'Nothing to answer. The Warden could not tell this ferret, and no lead above it is left.',
        });
        return write !== 'rejected';
      },
      ownerHang: async notice => await late.leadTeller.noteHang(notice),
      stillHangs: hangsNow(state, ferrets, async ferret => await late.hangsTold.stands(ferret)),
      leadSent: leadSent(conversation),
      mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
      memory: new StateMachineMembers(kernel.state, 'chat-leads'),
      log: (what, detail) => kernel.log.info(what, detail),
      token: randomUUID,
      nowMs,
    });
    late.chatLeads = chatLeads;
    return {
      lifecycleOrder: 5,
      arm: stopped => {
        const chatLeadsTick = (): void => {
          if (stopped()) return;
          void chatLeads.look().catch(error => kernel.log.warn('warden.chat_leads_unread', { error: String(error) }));
          void late.hangsTold.look().catch(error => kernel.log.warn('warden.hangs_unread', { error: String(error) }));
        };
        return { stopTick: kernel.clock.every(milliseconds(LOOK_MS), chatLeadsTick) };
      },
    };
  },
} satisfies WardenFeature;
