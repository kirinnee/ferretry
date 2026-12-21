import { MAX_BOARD_PAGE, UNFILED_PROJECT_ID, type BoardApi } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { EPISODE_TOLD, type ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { CiPull, CiWaitsPorts, OpenPulls } from './lib/ci-waits-service.ts';

/** The most pages of cards one look reads; a board larger than that is judged on the part read (fewer pull requests, never a wrong one). */
const MAX_PAGES = 4;

/**
 * The open pull requests the board's open cards link, each with the ferret that holds it (the card's assignee, else its owner).
 * A card of the Unfiled board has no project to read a repository through, and a pull request linked on two cards is one.
 * ONE PR IDENTITY, as Board keys a PR (`prIdentity`): GitHub's owner and repository names ignore case, so `O/R#7` and `o/r#7` are
 * one pull request, read once, held by the first card that links it, and named in lower case (its episodes are then one too).
 * `undefined` when Board is off or a page cannot be read: nothing is judged on a half-read board. `complete` is false when the
 * board had more pages than one look reads: a pull request missing from a part-read board is not thereby over.
 */
export async function openPulls(board: BoardApi | undefined): Promise<OpenPulls | undefined> {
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
          const [owner, name] = pr.repo.toLowerCase().split('/');
          const identity = `${owner ?? ''}/${name ?? ''}#${String(pr.number)}`;
          if (pr.state !== 'open' || owner === undefined || name === undefined || seen.has(identity)) continue;
          seen.add(identity);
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
      if (answer.nextCursor === null) return { pulls, complete: true };
      cursor = answer.nextCursor;
    }
    return { pulls, complete: false };
  } catch {
    return undefined;
  }
}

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
 * The ferret holding a conflicting pull request is typed to merge the base, under the episode (`MailboxCaller`'s `episode`):
 * the Mailbox takes at most one message of it, to this ferret or any other, ever. Whatever it answers is final for the episode
 * but a refusal the Mailbox gave the claim back for: a waiting notice is NEVER taken back (its words state nothing that can go
 * stale: the builder reads its pull request as it is when the notice lands, `conflictNotice`). A screen a person holds is
 * `later`, asked before anything is sent. Never throws.
 */
export const builderSender =
  (
    conversation: Pick<ConversationApi, 'send'>,
    ladderHeld: (id: string) => Promise<string | undefined>,
  ): CiWaitsPorts['builder'] =>
  async (id, message, sendId, episode) => {
    if ((await ladderHeld(id).catch(() => 'unknown')) !== undefined) return 'later';
    const sent = await conversation
      .send(id as FerretId, { kind: 'warden', episode }, { message, sendId, label: 'action' })
      .catch(() => undefined);
    // A throw: the claim may stand or not; the next look asks the Mailbox again, which answers `told` if it does.
    if (sent === undefined) return 'later';
    if (sent.ok) return 'sent';
    return sent.error.code === EPISODE_TOLD ? 'told' : 'later';
  };
