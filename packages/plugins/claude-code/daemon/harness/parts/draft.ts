import type { FerretId } from '@ferretry/kernel/contract';
import { draftIsCovered, lookAtScreen, type ScreenLook } from '@ferretry/std';
import { parseClaudeReply } from '../../lib/pane/reply-draft.ts';
import type { ClaudeCore, Serves } from './core.ts';
import { replyTurn } from './transcript.ts';

/** The most ferrets' last looks kept. */
const MAX_LOOKS = 256;

/**
 * The reply Claude Code is writing now (`Harness.replyDraft`, `docs/reply-streaming.md`): its words as the TUI paints them,
 * before its transcript file holds them (it gets a message only when it is finished).
 *
 * Only while the pane shows the harness at work. Its id is the turn plus how many replies the transcript already holds, so
 * a reply that lands and the next one the turn writes are two drafts. A reply the transcript's newest one already opens
 * is not a draft: it landed. The screen may be older than the transcript, so the last look is kept (`lookAtScreen`).
 */
export const draftPart = (core: ClaudeCore): Serves<'replyDraft'> => {
  const looks = new Map<FerretId, ScreenLook>();
  return {
    async replyDraft(ferret, signal) {
      const pane = await core.deps.replyPane?.(ferret);
      if (pane === undefined || pane.dead || !pane.alive || !pane.activeWork || signal.aborted) return undefined;
      const text = parseClaudeReply(pane.screen, pane.columns);
      if (text === undefined) return undefined;
      const turn = await replyTurn(core, ferret);
      // No turn is known (no proved transcript, or its newest window holds no turn start): no id that is distinct per turn and
      // block can be built and a landed reply cannot be told from a new one, so there is no draft (nothing streams as before).
      if (turn === undefined) return undefined;
      const look = lookAtScreen(text, turn, looks.get(ferret));
      looks.delete(ferret);
      looks.set(ferret, look);
      for (const oldest of looks.keys()) {
        if (looks.size <= MAX_LOOKS) break;
        looks.delete(oldest);
      }
      if (!look.fresh || draftIsCovered(text, turn.newest)) return undefined;
      return { id: look.id, turn: turn.turn, text };
    },
  };
};
