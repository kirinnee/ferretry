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
  conversation: Pick<ConversationApi, 'send' | 'sendRecord'>,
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
    tell: async (ferret, message, id) => {
      const sendId = `warden-overrule-${id}`;
      const to = ferret as FerretId;
      const sent = await conversation.send(to, { kind: 'warden' }, { message, sendId, label: 'action' });
      if (!sent.ok) return false;
      // The Mailbox's real record: told only when it is THIS send's own (not a combined delivery's row under another id),
      // accepted, queued or delivered, and not withdrawn.
      const record = await conversation.sendRecord(to, sendId);
      return (
        record !== undefined &&
        record.sendId === sendId &&
        record.withdrawn !== true &&
        (record.fate === 'accepted' || record.fate === 'queued' || record.fate === 'delivered')
      );
    },
  });
}
