import { MAX_BOARD_PAGE, UNFILED_PROJECT_ID, type BoardApi } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { conflictStands, failsOnBase } from './lib/ci-waits.ts';
import type { CiPull, CiWaitsPorts } from './lib/ci-waits-service.ts';
import type { LeadStill } from './lib/lead-teller.ts';
import { isTerminalStatus, type WardenSessionView } from './lib/types.ts';

/** The most pages of cards one look reads; a board larger than that is judged on the part read (fewer pull requests, never a wrong one). */
const MAX_PAGES = 4;

/**
 * The open pull requests the board's open cards link, each with the ferret that holds it (the card's assignee, else its owner).
 * A card of the Unfiled board has no project to read a repository through, and a pull request linked on two cards is one.
 * `undefined` when Board is off or a page cannot be read: nothing is judged on a half-read board.
 */
export async function openPulls(board: BoardApi | undefined): Promise<readonly CiPull[] | undefined> {
  if (board === undefined) return undefined;
  try {
    const seen = new Set<string>();
    const pulls: CiPull[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await board.cardsPage({
        state: 'open',
        limit: MAX_BOARD_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const card of answer.cards) {
        if (card.projectId === UNFILED_PROJECT_ID) continue;
        for (const pr of card.links.prs) {
          const [owner, name] = pr.repo.split('/');
          if (pr.state !== 'open' || owner === undefined || name === undefined || seen.has(pr.url)) continue;
          seen.add(pr.url);
          pulls.push({
            holder: card.assignee ?? card.owner,
            project: card.projectId,
            repo: { owner, name },
            number: pr.number,
            url: pr.url,
            ...(pr.baseRefName === undefined ? {} : { base: pr.baseRefName }),
          });
        }
      }
      if (answer.nextCursor === null) return pulls;
      cursor = answer.nextCursor;
    }
    return pulls;
  } catch {
    return undefined;
  }
}

/**
 * Whether what a CI report was written about is still true, read again at the moment of delivery. A base: it still fails the check
 * on the SAME head. A conflict: the pull request still has the SAME head, still conflicts with no CI begun, and its builder is
 * still stopped. A green or moved-on read, one that did not answer and Pulls being off are no (the report is then dropped).
 */
export const stillTrueOf =
  (pulls: () => PullsApi | undefined) =>
  async (still: LeadStill, fleet: readonly WardenSessionView[]): Promise<boolean> => {
    const port = pulls();
    if (port === undefined) return false;
    if (still.kind === 'base') {
      const read = await port.ciRuns(still.project, still.repo, { branch: still.base });
      return failsOnBase(read, still.check, still.sha);
    }
    // A builder that is live again can read its own conflict: the lead need not be told.
    const holder = fleet.find(session => session.config.id === still.holder);
    if (holder !== undefined && !isTerminalStatus(holder.state.status)) return false;
    return conflictStands(await port.ciRuns(still.project, still.repo, { pr: still.pr }), still.sha, still.base);
  };

/** Pulls' own read of one head's checks (newest run per check, skipped and cancelled copies ignored); Pulls off: it did not answer. */
export const ciRunsOf =
  (pulls: () => PullsApi | undefined): CiWaitsPorts['ciRuns'] =>
  async (pull, target) => {
    const port = pulls();
    return port === undefined
      ? { kind: 'unknown', why: 'Pulls is off' }
      : await port.ciRuns(pull.project, pull.repo, target);
  };

/**
 * The ferret holding a conflicting pull request is typed to merge the base, and ONLY when the Mailbox types it now. A send that
 * Mailbox accepts but keeps waiting (a hold on the screen, a busy pane, a revive) would be typed later, when the notice may no
 * longer be true (the base moved, the head changed), and nothing here would check it again: so it is taken back. `held` when it
 * was taken back with nothing left on the screen (tried again with a fresh read next look); `unsure` when it could not be, which
 * is settled and never sent again: the notice may still land, and a second one is worse. Never throws.
 */
export const builderSender =
  (
    conversation: Pick<ConversationApi, 'send' | 'cancelSend'>,
    ladderHeld: (id: string) => Promise<string | undefined>,
  ): CiWaitsPorts['builder'] =>
  async (id, message, sendId) => {
    if ((await ladderHeld(id)) !== undefined) return 'held';
    const sent = await conversation
      .send(id as FerretId, { kind: 'warden' }, { message, sendId, label: 'action' })
      .catch(() => undefined);
    if (sent?.ok !== true) return 'refused';
    if (sent.value.disposition === 'sent' || sent.value.disposition === 'delivered') return 'sent';
    const back = await conversation.cancelSend(id as FerretId, sent.value.sendId ?? sendId).catch(() => undefined);
    return back?.ok === true && (back.value.cancelEffect === 'cleared' || back.value.cancelEffect === 'not_in_pane')
      ? 'held'
      : 'unsure';
  };
