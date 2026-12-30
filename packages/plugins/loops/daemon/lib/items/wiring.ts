/**
 * Builds the owner-items reconcile from the plugin's own parts (watch service, board and conversation ports), runs it at
 * boot, on a kick and every 15 seconds.
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { RoundBoard, RoundFerrets } from '../rounds/ports.ts';
import type { WatchService } from '../watch/service.ts';
import { OwnerItems } from './owner-items.ts';
import { wakeAdapter } from '../rounds/adapters.ts';

const ITEMS_JOB = 'loops-owner-items';
const ITEMS_SECONDS = 15;

export interface OwnerItemsWiring {
  readonly items: OwnerItems;
  /** A watch changed: look at the owner's items now. Never throws, never waits. */
  readonly kick: () => void;
}

export function buildOwnerItems(input: {
  readonly kernel: KernelPorts;
  readonly watches: Pick<WatchService, 'waiting' | 'facts' | 'startedAlone' | 'startAlone' | 'turnedAway'>;
  readonly board: Pick<RoundBoard, 'about'>;
  readonly ferrets: Pick<RoundFerrets, 'leadStanding' | 'leadAlive'>;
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
      startedAlone: async () => await input.watches.startedAlone(),
      startAlone: async task => await input.watches.startAlone(task),
      turnedAway: async task => await input.watches.turnedAway(task),
    },
    board: input.board,
    tell: (ferret, sendId, message) => wake.send(ferret, sendId, message),
    leadStanding: ferret => input.ferrets.leadStanding(ferret),
    leadAlive: ferret => input.ferrets.leadAlive(ferret),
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
