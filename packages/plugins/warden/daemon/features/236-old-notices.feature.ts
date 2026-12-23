import { milliseconds, minutes } from '@ferretry/std';
import { closeOldNotices } from '../lib/old-notices.ts';
import { OLD_NOTICE_RULES } from '../lib/old-notice-rules.ts';
import type { WardenFeature } from './types.ts';

/** How soon after the Warden starts the first clean-up runs: Asks and Ferrets are up by then, and nothing waits for it. */
const FIRST_LOOK_MS = 20_000;

/**
 * Old notices close themselves (`lib/old-notices.ts`): once shortly after the Warden starts, in the background, and then with the
 * ordinary pass. It never runs two at once, closes at most one batch a time, and a pass that fails says so in the log and tries again
 * at the next one.
 */
export default {
  id: 'old-notices',
  register: ({ kernel, ferrets, agenda }) => {
    let running: Promise<void> | undefined;
    const look = (stopped: () => boolean): void => {
      if (running !== undefined || stopped()) return;
      running = (async () => {
        try {
          const closed = await closeOldNotices({
            open: async () => await agenda.openOldNotices(),
            liveFerrets: async () => {
              const live = await ferrets.list();
              // An empty list proves nothing (a daemon still starting): no ferret is taken for gone from it.
              return live.length === 0 ? undefined : new Set<string>(live.map(ferret => ferret.id));
            },
            close: async ids => await agenda.closeOldNotices(ids),
            nowMs: () => kernel.clock.nowMs(),
            rules: OLD_NOTICE_RULES,
          });
          if (closed > 0) kernel.log.info('warden.old_notices_closed', { closed });
        } catch (error) {
          kernel.log.warn('warden.old_notices_unread', {
            reason: error instanceof Error ? error.message : String(error),
          });
        } finally {
          running = undefined;
        }
      })();
    };
    return {
      lifecycleOrder: 100,
      arm: stopped => {
        const first = kernel.clock.after(milliseconds(FIRST_LOOK_MS), () => look(stopped));
        const every = kernel.clock.every(minutes(10), () => look(stopped));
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
