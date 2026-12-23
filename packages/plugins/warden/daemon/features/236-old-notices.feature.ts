import { milliseconds, minutes } from '@ferretry/std';
import { closeOldNotices } from '../lib/old-notices.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateMachineMembers, StateWardenStateStore } from '../adapters/index.ts';
import { AUTO_MOVE_FAILED_REF } from '../lib/auto-move-failures.ts';
import { oldNoticeRules } from '../lib/old-notice-rules.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { instantMs } from '../lib/time.ts';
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
  register: ({ kernel, ferrets, agenda, late }) => {
    let running: Promise<void> | undefined;
    const memory = new StateWardenStateStore(kernel.state);
    const listed = new StateMachineMembers(kernel.state, AUTO_MOVE_FAILED_REF);
    const rules = oldNoticeRules({
      // The ferrets on the ONE list of ferrets that wait for a login; an unreadable list says nothing.
      listedForMove: async () => {
        try {
          return new Set(Object.keys(await listed.read()));
        } catch {
          return undefined;
        }
      },
      // Whether the ferret still sits on a usage limit, read the way the sweep reads it. A ferret that cannot be read, or limits
      // that cannot be read, is `undefined`: its notice stays.
      waitsForLogin: async ferret => {
        const view = await ferrets.get(ferret as FerretId).catch(() => undefined);
        if (view === undefined) return undefined;
        if (view.state === 'stopped') return false;
        if (ferrets.paneLimits === undefined) return undefined;
        try {
          const limits = await ferrets.paneLimits();
          if (limits.some(limit => limit.ferret === ferret)) return true;
          if (!(await late.waitingForReset()).includes(ferret)) return false;
          const prompt = await ferrets.prompt?.(ferret as FerretId);
          return prompt === undefined ? undefined : prompt.limit !== undefined;
        } catch {
          return undefined;
        }
      },
      // The pause auto-revive stored in the Warden's own memory; unreadable memory throws, so its notice stays.
      breakerUntilMs: async () => {
        const until = parseWardenRuntimeState(await memory.read()).revive?.breaker?.until;
        return until === undefined ? null : (instantMs(until) ?? Number.POSITIVE_INFINITY);
      },
      ferretRuns: async ferret => {
        const view = await ferrets.get(ferret as FerretId).catch(() => undefined);
        return view === undefined ? undefined : view.state !== 'stopped';
      },
    });
    const look = (stopped: () => boolean): void => {
      if (running !== undefined || stopped()) return;
      running = (async () => {
        try {
          const closed = await closeOldNotices({
            open: async () => await agenda.openOldNotices(),
            liveFerrets: async () => {
              // A roster Ferrets does not say is complete proves nothing about who is gone: before AND after the read.
              if ((await ferrets.rosterComplete?.()) !== true) return undefined;
              const live = await ferrets.list();
              if ((await ferrets.rosterComplete?.()) !== true) return undefined;
              // An empty list proves nothing either (a daemon still starting): no ferret is taken for gone from it.
              return live.length === 0 ? undefined : new Set<string>(live.map(ferret => ferret.id));
            },
            close: async ids => await agenda.closeOldNotices(ids),
            nowMs: () => kernel.clock.nowMs(),
            rules,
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
