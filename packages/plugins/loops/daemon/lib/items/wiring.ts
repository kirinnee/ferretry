/**
 * Builds the owner-items reconcile from the plugin's own parts (watch service, run store, board and conversation ports), runs it at
 * boot, on a kick and every 15 seconds.
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { RoundBoard, RoundFerrets } from '../rounds/ports.ts';
import type { RunStore } from '../rounds/run-store.ts';
import type { WatchService } from '../watch/service.ts';
import { isLeadGoneReason } from '../../../contract/round-run.ts';
import { WATCH_APPROVAL_ON_AGENDA } from '../../../contract/watch-approval.ts';
import { OwnerItems } from './owner-items.ts';
import { wakeAdapter } from '../rounds/adapters.ts';

const ITEMS_JOB = 'loops-owner-items';
const ITEMS_SECONDS = 15;

export interface OwnerItemsWiring {
  readonly items: OwnerItems;
  /** A watch or a hold changed: look at the owner's items now. Never throws, never waits. */
  readonly kick: () => void;
}

export function buildOwnerItems(input: {
  readonly kernel: KernelPorts;
  readonly watches: Pick<WatchService, 'waiting' | 'facts'>;
  readonly runs: Pick<RunStore, 'tripped' | 'get'> & Partial<Pick<RunStore, 'leadGone'>>;
  readonly board: Pick<RoundBoard, 'hold'>;
  readonly ferrets: Pick<RoundFerrets, 'leadStanding'>;
  readonly asks: () => AsksApiV2 | undefined;
  readonly conversation: () => ConversationApi | undefined;
}): OwnerItemsWiring {
  const { kernel } = input;
  const warn = (what: string, detail: Readonly<Record<string, string>>): void =>
    kernel.log.warn(`loops: ${what}`, detail);
  const wake = wakeAdapter(input.conversation, (what, detail) =>
    warn(what, { ...Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, String(v)])) }),
  );
  const items = new OwnerItems({
    asks: input.asks,
    watches: {
      waiting: async () => await input.watches.waiting(),
      read: async task => await input.watches.facts(task),
    },
    runs: {
      tripped: async () =>
        (await input.runs.tripped())
          .filter(run => !run.reason?.startsWith('budget-used:'))
          .map(run => ({ task: run.task, generation: run.generation, lead: run.lead })),
      leadGone: async () =>
        ((await input.runs.leadGone?.()) ?? []).map(run => ({
          task: run.task,
          generation: run.generation,
          lead: run.lead,
        })),
      leadGoneOf: async (task, generation) => {
        const run = await input.runs.get(task);
        return (
          run !== undefined && run.generation === generation && run.state === 'stopped' && isLeadGoneReason(run.reason)
        );
      },
      leadOf: async task => (await input.runs.get(task))?.lead,
    },
    board: input.board,
    tell: (ferret, sendId, message) => wake.send(ferret, sendId, message),
    leadStanding: ferret => input.ferrets.leadStanding(ferret),
    watchApprovalOnAgenda: WATCH_APPROVAL_ON_AGENDA,
    warn,
  });
  kernel.jobs.add({
    id: ITEMS_JOB,
    schedule: { every: seconds(ITEMS_SECONDS) },
    run: async () => {
      await items.reconcile();
    },
  });
  return { items, kick: () => void items.reconcile() };
}
