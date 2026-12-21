import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { CommandOverrules, type CommandRefusals } from '../lib/command-overrules.ts';
import { maskedSummary } from '../lib/masked-summary.ts';
import { StateMachineMembers } from './state-store.ts';

const ROW = z.strictObject({
  ferret: z.string().min(1),
  launch: z.string().min(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  masked: z.string(),
  at: z.number().finite(),
  state: z.enum(['refused', 'masked', 'allowed', 'used', 'pressed', 'expired']),
  allowedAt: z.number().finite().optional(),
  until: z.number().finite().optional(),
});

/** The shared state writer preserves every other feature's members; no raw command is ever handed to it. */
export function commandOverrules(
  kernel: Pick<KernelPorts, 'state' | 'clock' | 'redaction'>,
  monotonicMs: () => number,
  ferrets: Pick<FerretsApi, 'handle'>,
  conversation: Pick<ConversationApi, 'send' | 'sendRecord' | 'retrySend'>,
): CommandOverrules {
  const members = new StateMachineMembers(kernel.state, 'warden:command-overrules');
  return new CommandOverrules({
    store: {
      read: async () => {
        const rows: Record<string, z.infer<typeof ROW>> = {};
        for (const [id, value] of Object.entries(await members.read())) {
          if (value.length !== 1) throw new Error('The saved command refusals could not be read.');
          try {
            rows[id] = ROW.parse(JSON.parse(value[0]!));
          } catch {
            throw new Error('The saved command refusals could not be read.');
          }
        }
        return rows;
      },
      write: async (rows: CommandRefusals) =>
        await members.write(Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, [JSON.stringify(row)]]))),
    },
    nowMs: () => kernel.clock.nowMs(),
    monotonicMs,
    id: randomUUID,
    launch: async id => await ferrets.handle(id as FerretId),
    digest: async command => createHash('sha256').update(command, 'utf8').digest('hex'),
    mask: async command => await maskedSummary(kernel.redaction, command),
    tell: async (ferret, message, id, again) => {
      const sendId = `warden-overrule-${id}`;
      const to = ferret as FerretId;
      // The Mailbox's own fate: a send it kept but that timed out, was cancelled or cannot be accounted for was NOT told.
      const told = (fate: string | undefined): boolean =>
        fate !== 'timed_out' && fate !== 'cancelled' && fate !== 'unaccounted';
      const prior = again ? await conversation.sendRecord(to, sendId) : undefined;
      if (prior !== undefined) {
        // A send the Mailbox definitely failed is retried by the Mailbox itself; any other earlier send stands as it is.
        if (prior.fate !== 'timed_out' && prior.fate !== 'cancelled') return told(prior.fate);
        const retried = await conversation.retrySend(to, sendId);
        return retried.ok && told(retried.value.fate);
      }
      const sent = await conversation.send(to, { kind: 'warden' }, { message, sendId, label: 'action' });
      return sent.ok && told(sent.value.fate);
    },
  });
}
