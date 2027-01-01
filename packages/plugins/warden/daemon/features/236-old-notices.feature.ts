import { milliseconds, minutes } from '@ferretry/std';
import { closeOldNotices } from '../lib/old-notices.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateListedNotices, StateWardenStateStore } from '../adapters/index.ts';
import { AUTO_MOVE_FAILED_REF } from '../lib/auto-move-failures.ts';
import { oldNoticeRules } from '../lib/old-notice-rules.ts';
import { ReviveStateSchema } from '../lib/state.ts';
import { instantMs } from '../lib/time.ts';
import { hangsNow } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the clean-up looks again. Closing costs nobody a message, and a "died" notice of a ferret that runs again must not stand for long. */
const OLD_NOTICES_EVERY = minutes(2);

/** How soon after the Warden starts the first clean-up runs: Asks and Ferrets are up by then, and nothing waits for it. */
const FIRST_LOOK_MS = 20_000;

/**
 * Old notices close themselves (`lib/old-notices.ts`): once shortly after the Warden starts, in the background, and then with the
 * ordinary pass. It never runs two at once, closes at most one batch a time, and a pass that fails says so in the log and tries again
 * at the next one.
 */
export default {
  id: 'old-notices',
  register: ({ late, kernel, ferrets, agenda }) => {
    let running: Promise<void> | undefined;
    const memory = new StateWardenStateStore(kernel.state);
    const receipt = new StateListedNotices(kernel.state);
    const rules = oldNoticeRules({
      // The ferrets the ONE list of ferrets that wait for a login SHOWED when its raise last succeeded (the receipt, not the members
      // written before the raise); an unreadable receipt says nothing.
      listedForMove: async () => {
        try {
          // A member is `id` or `id#episode`: the ferret is what counts.
          return new Set([...(await receipt.read(AUTO_MOVE_FAILED_REF))].map(member => member.split('#')[0] ?? member));
        } catch {
          return undefined;
        }
      },
      // Whether the ferret still sits on a usage limit. `false` only on a POSITIVE read of THIS ferret: it is stopped, it is working
      // now, or its own prompt read says there is no limit. A missing pane-limit row proves nothing (an unread state and an elapsed
      // reset of a ferret still parked are both left out of it), so everything else is `undefined` and the notice stays.
      waitsForLogin: async ferret => {
        const view = await ferrets.get(ferret as FerretId).catch(() => undefined);
        if (view === undefined) return undefined;
        if (view.state === 'stopped' || view.state === 'working') return false;
        try {
          const limits = (await ferrets.paneLimits?.()) ?? [];
          if (limits.some(limit => limit.ferret === ferret)) return true;
          const prompt = await ferrets.prompt?.(ferret as FerretId);
          // Ferrets answers a failed read with `{ unreadable: true }`: that is no word about a limit.
          if (prompt === undefined || prompt.unreadable === true) return undefined;
          return prompt.limit !== undefined;
        } catch {
          return undefined;
        }
      },
      // The pause auto-revive stored in the Warden's own memory. Unreadable memory THROWS, and so does a revive section that is
      // there but does not parse (the tolerant reader would drop it and read "no pause"): the notice stays. Only a section that is
      // absent, or valid without a pause, is `null`.
      breakerUntilMs: async () => {
        const raw = ((await memory.read()) as Record<string, unknown> | undefined)?.revive;
        if (raw === undefined) return null;
        const parsed = ReviveStateSchema.safeParse(raw);
        if (!parsed.success) throw new Error('the stored revive section cannot be read');
        const until = parsed.data.breaker?.until;
        return until === undefined ? null : (instantMs(until) ?? Number.POSITIVE_INFINITY);
      },
      stillHangs: hangsNow(memory, ferrets, async ferret => await late.hangsTold.stands(ferret)),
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
        const every = kernel.clock.every(OLD_NOTICES_EVERY, () => look(stopped));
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
