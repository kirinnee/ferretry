import { milliseconds } from '@ferretry/std';
import { FerretHistoryFiles, FerretSignal, type RunnerHandle } from '../../contract/index.ts';
import { FollowedConversations } from '../lib/ferrets/followed-conversation.ts';
import { journalSaysHeld } from '../lib/ferrets/held-before.ts';
import { harnessFrom } from '../lib/harnesses.ts';
import { HOOK_CONVERSATION_LIMIT, HookSignalLimiter } from '../lib/hook-signal/limiter.ts';
import { hookSignalRoutes } from '../lib/runtime/mounts/hook-signal.ts';
import { callerFerret } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The largest journal that is asked whether the ferret was in a conversation: it is read whole or not at all, and a larger one is a "no". */
const JOURNAL_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * A harness's own hook reports about its ferret (Claude's `Stop`, `Notification`, `PreCompact`; four of Codex's): a fact the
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
    recordFollowed: async (ferret, from, to, change) =>
      await service.recordFollowedConversation(ferret, from, to, change),
    history: f.appendHistory,
    heldBefore: async (ferret, conversation) => {
      const journal = await kernel.state.checkedRecords(FerretHistoryFiles, {
        maxBytes: JOURNAL_LIMIT_BYTES,
        name: ferret,
      });
      return journal.ok && journalSaysHeld(journal.value, ferret, conversation);
    },
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    typed: ferret => f.typedTexts.recent(ferret),
    warn: sentence => f.log.warn(sentence),
  });
  return {
    routes: hookSignalRoutes({
      ferretOf: callerFerret,
      knows: ferret => registry.get(ferret) !== undefined,
      admit: (ferret, conversationReport) =>
        (conversationReport ? conversations : limiter).admit(ferret, kernel.clock.nowMs()),
      report: (ferret, kind, background) => {
        if (kind === 'turn-done') {
          f.late.over?.turnEnded(ferret, background);
          // Before anybody else hears it: a done that stands is carried out first. The report itself never waits for that.
          void f.late.doneSaid
            ?.turnEnded(ferret)
            .catch((error: unknown) => f.log.warn(`the end of a done turn was not looked at: ${String(error)}`));
        }
        hooks.observe(FerretSignal, { ferret, kind, at: kernel.clock.now() });
      },
      began: ferret => f.late.over?.turnBegan(ferret),
      conversation: (ferret, conversation) => followed.seen(ferret, conversation),
    }),
  };
}

export default { id: 'hook-signal', register } satisfies FerretsFeature;
