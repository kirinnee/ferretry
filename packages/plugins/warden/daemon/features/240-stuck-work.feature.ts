import { milliseconds, minutes } from '@ferretry/std';
import { StateWardenStateStore } from '../adapters/index.ts';
import { StateStuckWork } from '../adapters/stuck-work.ts';
import { ferretLetters } from '../lib/ferret-letters.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { stuckRowSourcesOf } from '../lib/stuck-work-rows.ts';
import { StuckWorkSweep } from '../lib/stuck-sweep.ts';
import { cardUnmoved, pastItsTime, waitsNow } from '../lib/stuck-unmoved.ts';
import { isoFromMs } from '../lib/time.ts';
import { BINARY } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { StandsWhy, TaskView } from '@ferretry/plugin-board/contract';

/** How soon after the Warden starts the FIRST look is taken: counting starts there, and nothing older is told for an hour after. */
const FIRST_LOOK_MS = 30_000;

/**
 * THE WAY UP (`lib/stuck-work.ts`): a stale task or a resting agenda item whose ferret does not move is told to
 * the ferret's lead once, and a period later is a row of the ONE quiet machine item "Stuck work". Its own timer and its own small
 * state file: the sweep, the board and Agenda are not touched, and a look that fails changes nothing and is taken again.
 */
export default {
  id: 'stuck-work',
  register: ({ host, kernel, agenda, remedies, fleetNow, late, currentConfig }) => {
    const store = new StateStuckWork(kernel.state);
    const state = new StateWardenStateStore(kernel.state);
    /** The open cards as the look's one read saw them, by key. */
    let open: ReadonlyMap<string, TaskView> = new Map();
    /** Why each of them that stands for a reason stands, by id. */
    let stands: ReadonlyMap<string, StandsWhy> = new Map();
    const sweep = new StuckWorkSweep({
      leadsTold: ({ told, ...looks }) => host.board()?.leadsTold?.('stuck-work', told, looks),
      letters: async fleet =>
        ferretLetters(parseWardenRuntimeState(await state.read()).idleAlone ?? {}, await late.chatLeads.hangs(), fleet),
      // ONE read of every open card per look: the stale ones are the first list, and the remembered ones are asked of the
      // same snapshot (`unmoved`), so no card is read one by one.
      staleTasks: async () => {
        const board = host.board();
        if (board === undefined) {
          open = new Map();
          return [];
        }
        const cards: TaskView[] = [];
        let cursor: string | undefined;
        do {
          const page = await board.cardsPage({
            state: 'open',
            limit: 500,
            ...(cursor === undefined ? {} : { cursor }),
          });
          cards.push(...page.cards);
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        open = new Map(cards.map(card => [`task:${card.id}`, card]));
        stands = (await board.orphanedCards()).stands ?? new Map();
        return cards.filter(card => card.activity === 'stale');
      },
      unmoved: async remembered =>
        remembered.flatMap(task => {
          const card = open.get(task.key);
          return card !== undefined && cardUnmoved(card, task) && !waitsNow(stands.get(card.id)) ? [card] : [];
        }),
      takeTheirTurn: async () =>
        [...open.values()].filter(card => stands.get(card.id) === 'busy' && pastItsTime(card, kernel.clock.nowMs())),
      resting: async () => await agenda.restingItems(),
      fleet: fleetNow,
      extra: async () => await stuckRowSourcesOf(kernel).rows(),
      enabled: async () => (await currentConfig()).enabled,
      mayNudge: async () => (await currentConfig()).mayActAlone.nudge,
      offline: async () => await late.outage.offlineNow(),
      read: async () => await store.read(),
      write: async memory => await store.write(memory),
      // The gate's refusal (OfflineRefusedError, the internet is down) is read by the sweep: nothing is listed or counted for it.
      nudge: async (ferret, message) => await remedies.nudge(ferret, message, 'lead-only'),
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
