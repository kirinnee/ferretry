import { milliseconds, minutes } from '@ferretry/std';
import { StateStuckWork } from '../adapters/stuck-work.ts';
import { stuckRowSourcesOf } from '../lib/stuck-work-rows.ts';
import { StuckWorkSweep } from '../lib/stuck-sweep.ts';
import { cardUnmoved } from '../lib/stuck-unmoved.ts';
import { isoFromMs } from '../lib/time.ts';
import { BINARY } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { TaskId, TaskView } from '@ferretry/plugin-board/contract';

/** How soon after the Warden starts the FIRST look is taken: counting starts there, and nothing older is told for an hour after. */
const FIRST_LOOK_MS = 30_000;

/**
 * THE WAY UP (`lib/stuck-work.ts`): a stale task or a resting agenda item whose ferret did not move after its reminders is told to
 * the ferret's lead once, and a period later is a row of the ONE quiet machine item "Stuck work". Its own timer and its own small
 * state file: the sweep, the board and Agenda are not touched, and a look that fails changes nothing and is taken again.
 */
export default {
  id: 'stuck-work',
  register: ({ host, kernel, agenda, remedies, fleetNow, late, currentConfig }) => {
    const store = new StateStuckWork(kernel.state);
    const sweep = new StuckWorkSweep({
      staleTasks: async () => {
        const board = host.board();
        if (board === undefined) return [];
        const tasks: TaskView[] = [];
        let cursor: string | undefined;
        do {
          const page = await board.cardsPage({
            activity: 'stale',
            state: 'open',
            limit: 500,
            ...(cursor === undefined ? {} : { cursor }),
          });
          tasks.push(...page.cards);
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        return tasks;
      },
      reminded: async () => {
        const board = host.board();
        return board === undefined ? {} : await board.remindedAt();
      },
      unmoved: async remembered => {
        const board = host.board();
        if (board === undefined) return [];
        const cards = await Promise.all(
          remembered.map(async task => ({ task, card: await board.card(task.key.slice('task:'.length) as TaskId) })),
        );
        return cards.flatMap(({ task, card }) => (card !== undefined && cardUnmoved(card, task) ? [card] : []));
      },
      resting: async () => await agenda.restingItems(),
      fleet: fleetNow,
      extra: async () => await stuckRowSourcesOf(kernel).rows(),
      enabled: async () => (await currentConfig()).enabled,
      mayNudge: async () => (await currentConfig()).mayActAlone.nudge,
      offline: async () => await late.outage.offlineNow(),
      read: async () => await store.read(),
      write: async memory => await store.write(memory),
      // The gate's refusal (OfflineRefusedError, the internet is down) is read by the sweep: nothing is listed or counted for it.
      nudge: async (ferret, message) => await remedies.nudge(ferret, message),
      sync: async (item, announce) => await agenda.standingStuck(item, announce),
      now: () => isoFromMs(kernel.clock.nowMs()),
      clientName: BINARY,
      log: (type, data) => kernel.log.info(type, data),
    });
    let running: Promise<void> | undefined;
    const look = (stopped: () => boolean): void => {
      if (running !== undefined || stopped()) return;
      running = sweep.look().finally(() => {
        running = undefined;
      });
    };
    return {
      lifecycleOrder: 100,
      arm: stopped => {
        const first = kernel.clock.after(milliseconds(FIRST_LOOK_MS), () => look(stopped));
        const every = kernel.clock.every(minutes(5), () => look(stopped));
        return {
          stopTick: () => {
            first();
            every();
          },
          drain: async () => await running,
        };
      },
    };
  },
} satisfies WardenFeature;
