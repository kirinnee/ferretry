import { minutes } from '@ferretry/std';
import { holdersOf, lookAtPullNotices, pullNoticeRows } from '../lib/pull-notices.ts';
import { stuckRowSourcesOf } from '../lib/stuck-work-rows.ts';
import type { WardenFeature } from './types.ts';

/** The Board counts a Warden that did not ask for three minutes as away: a look a minute leaves room for two that fail. */
const EVERY = minutes(1);

/**
 * PULL REQUESTS NOBODY TOOK (`lib/pull-notices.ts`): each minute the Warden asks the Board whose time is over and says the next step. What is left for the owner
 * at the very end is a row of the one item "Stuck work", beside the tasks and the agenda items.
 */
export default {
  id: 'pull-notices',
  register: ({ host, kernel, fleetNow, late, currentConfig }) => {
    const way = () => host.board()?.pullNotices;
    stuckRowSourcesOf(kernel).add({
      rows: async () => {
        const left = (await way()?.left()) ?? [];
        const board = host.board();
        return pullNoticeRows(left, board === undefined ? undefined : await holdersOf(left, board));
      },
    });
    let running: Promise<void> | undefined;
    const look = (stopped: () => boolean): void => {
      if (running !== undefined || stopped()) return;
      running = lookAtPullNotices({
        way,
        fleet: fleetNow,
        enabled: async () => (await currentConfig()).enabled,
        mayNudge: async () => (await currentConfig()).mayActAlone.nudge,
        offline: async () => await late.outage.offlineNow(),
        log: (type, data) => kernel.log.info(type, data),
      }).finally(() => {
        running = undefined;
      });
    };
    return {
      lifecycleOrder: 105,
      arm: stopped => ({ stopTick: kernel.clock.every(EVERY, () => look(stopped)), drain: async () => await running }),
    };
  },
} satisfies WardenFeature;
