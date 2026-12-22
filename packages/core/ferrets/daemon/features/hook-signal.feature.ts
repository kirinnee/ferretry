import { milliseconds } from '@ferretry/std';
import { FerretSignal, type RunnerHandle } from '../../contract/index.ts';
import { FollowedConversations } from '../lib/ferrets/followed-conversation.ts';
import { harnessFrom } from '../lib/harnesses.ts';
import { HOOK_CONVERSATION_LIMIT, HookSignalLimiter } from '../lib/hook-signal/limiter.ts';
import { hookSignalRoutes } from '../lib/runtime/mounts/hook-signal.ts';
import { callerFerret } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * A harness's own hook reports about its ferret (Claude's `Stop`, `Notification`, `PreCompact`; Codex's next): a fact the
 * daemon turns into the `ferret.signal` hook, which Warden hears to sweep at once. Nothing is stored here: the report is
 * only worth acting on now, and the journal and the transcript already hold what happened.
 *
 * The one report that is not a state is the conversation the harness says it is in (`conversation-seen`): it is no
 * `ferret.signal` (the Warden would take it for a turn), has a rate window of its own, and goes to the judge that follows
 * a harness that went on in another conversation by itself (`lib/ferrets/followed-conversation.ts`).
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry, service } = f;
  const limiter = new HookSignalLimiter();
  const conversations = new HookSignalLimiter(HOOK_CONVERSATION_LIMIT);
  const followed = new FollowedConversations({
    record: ferret => registry.get(ferret),
    holdersOf: (conversation, except) =>
      registry
        .list()
        .filter(summary => summary.id !== except && registry.get(summary.id)?.harnessConversation === conversation)
        .map(summary => summary.id),
    harness: record => harnessFrom(hooks, record.harness),
    leases: f.leases,
    panePid: async record => {
      const identity =
        record.handle === undefined
          ? undefined
          : await f.runnerOf(record.id)?.identify?.(record.handle as RunnerHandle, record.id);
      return identity === undefined || identity === 'gone' ? undefined : identity.pid;
    },
    exclusive: async (ferret, work) => await service.exclusive(ferret, work),
    recordFollowed: async (ferret, from, to) => await service.recordFollowedConversation(ferret, from, to),
    nowMs: () => kernel.clock.nowMs(),
    history: f.appendHistory,
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    warn: sentence => f.log.warn(sentence),
  });
  return {
    routes: hookSignalRoutes({
      ferretOf: callerFerret,
      knows: ferret => registry.get(ferret) !== undefined,
      admit: (ferret, conversationReport) =>
        (conversationReport ? conversations : limiter).admit(ferret, kernel.clock.nowMs()),
      report: (ferret, kind) => hooks.observe(FerretSignal, { ferret, kind, at: kernel.clock.now() }),
      conversation: (ferret, conversation) => followed.seen(ferret, conversation),
    }),
  };
}

export default { id: 'hook-signal', register } satisfies FerretsFeature;
