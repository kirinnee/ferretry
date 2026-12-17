import { draftIsCovered } from '@ferretry/std';
import { parseClaudeReply } from '../../lib/pane/reply-draft.ts';
import type { ClaudeCore, Serves } from './core.ts';
import { replyTurn } from './transcript.ts';

/**
 * The reply Claude Code is writing now (`Harness.replyDraft`, `docs/reply-streaming.md`): its words as the TUI paints them,
 * before its transcript file holds them (it gets a message only when it is finished).
 *
 * Only while the pane shows the harness at work. Its id is the turn plus how many replies the transcript already holds, so
 * a reply that lands and the next one the turn writes are two drafts. A reply the transcript's newest one already opens
 * is not a draft: it landed.
 */
export const draftPart = (core: ClaudeCore): Serves<'replyDraft'> => ({
  async replyDraft(ferret, signal) {
    const pane = await core.deps.replyPane?.(ferret);
    if (pane === undefined || pane.dead || !pane.alive || !pane.activeWork || signal.aborted) return undefined;
    const text = parseClaudeReply(pane.screen, pane.columns);
    if (text === undefined) return undefined;
    const turn = await replyTurn(core, ferret);
    if (draftIsCovered(text, turn?.newest)) return undefined;
    return { id: `${turn?.turn ?? 'unproved'}:${turn?.landed ?? 0}`, text };
  },
});
