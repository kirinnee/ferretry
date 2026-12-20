import { draftIsCovered } from '@ferretry/std';
import { parseCodexReply } from '../../lib/pane-reply.ts';
import type { HarnessPart } from './context.ts';

/**
 * The reply Codex is writing now (`Harness.replyDraft`, `docs/reply-streaming.md`): its words as the TUI paints them,
 * before its rollout holds them (it gets a message only when it is finished).
 *
 * Codex draws no "Working" row while its message streams, so "the pane shows work" is not the proof here: the parser
 * itself says the turn is over (`Worked for` follows the words) and reads nothing then. The id is the turn's start plus
 * how many agent messages the rollout already holds, so a message that lands and the next one the turn writes are two
 * drafts. A message the rollout's newest one already opens is not a draft: it landed.
 */
export const draftPart: HarnessPart<'replyDraft'> = ({ options, rollouts }) => ({
  async replyDraft(ferret, signal) {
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
