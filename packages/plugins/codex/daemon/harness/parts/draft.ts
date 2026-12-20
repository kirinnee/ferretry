import { draftIsCovered } from '@ferretry/std';
import { CODEX_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import type { CodexProtocolDraft } from '../../../contract/protocol-route.ts';
import { openDraft, threadView } from '../../lib/app-server/view.ts';
import { parseCodexReply } from '../../lib/pane-reply.ts';
import type { HarnessPart } from './context.ts';

/**
 * The reply Codex is writing now: protocol launches read the shared thread's open agent-message item. An ended item,
 * turn or gap offers nothing until a new item starts; it never falls through to stale pane text. Typed launches keep
 * the pane draft below. Live replies off offers neither source, without opening a link or capturing a pane.
 *
 * Codex draws no "Working" row while its message streams, so "the pane shows work" is not the proof here: the parser
 * itself says the turn is over (`Worked for` follows the words) and reads nothing then. The id is the turn's start plus
 * how many agent messages the rollout already holds, so a message that lands and the next one the turn writes are two
 * drafts. A message the rollout's newest one already opens is not a draft: it landed.
 */
export const draftPart: HarnessPart<'replyDraft'> = ({ options, rollouts, kernel }) => ({
  async replyDraft(ferret, signal) {
    if (signal.aborted || options.protocol?.liveReplies() === false) return undefined;
    if (options.protocol !== undefined) {
      try {
        const recorded = await kernel.state.read(CODEX_LAUNCH_SETTINGS, ferret);
        if (!recorded.ok || signal.aborted) return undefined;
        if (recorded.value?.channel === 'protocol') {
          const thread = await options.protocol.threads.thread(ferret, signal);
          if (thread === undefined || thread.link.state !== 'ready' || signal.aborted) return undefined;
          const view = threadView(thread.view(), thread.threadId);
          const open = view === undefined ? undefined : openDraft(view);
          if (open === undefined || open.text.length === 0) return undefined;
          const draft: CodexProtocolDraft = { ...open, threadId: thread.threadId };
          return { id: draft.id, turn: draft.turnId, text: draft.text };
        }
      } catch {
        // An unknown route must not replay pane words from an ended protocol draft.
        return undefined;
      }
    }
    const pane = await options.replyPane?.(ferret);
    if (pane === undefined || pane.dead || !pane.alive || signal.aborted) return undefined;
    const text = parseCodexReply(pane.screen, pane.columns);
    if (text === undefined) return undefined;
    const turn = await rollouts.replyTurn(ferret);
    // No turn is known (no proved transcript, or its newest window holds no turn start): no id that is distinct per turn and
    // block can be built and a landed reply cannot be told from a new one, so there is no draft (nothing streams as before).
    if (turn === undefined || draftIsCovered(text, turn.newest)) return undefined;
    return { id: `${turn.turn}:${turn.landed}`, turn: turn.turn, text };
  },
});
