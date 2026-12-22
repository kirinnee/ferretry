import { MAX_BOARD_PAGE, UNFILED_PROJECT_ID, type BoardApi } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import { failsOnBase } from './lib/ci-waits.ts';
import type { CiPull, CiWaitsPorts } from './lib/ci-waits-service.ts';
import type { LeadBaseStill } from './lib/lead-teller.ts';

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
 * Whether a base still fails the check a report was written about, on the SAME head, read again at the moment of delivery: a
 * complete read that says so is yes; a green one, a base that moved on, one that did not answer and Pulls being off are no
 * (the report is then dropped).
 */
export const stillFailingOnBase =
  (pulls: () => PullsApi | undefined) =>
  async (still: LeadBaseStill): Promise<boolean> => {
    const read = await pulls()?.ciRuns(still.project, still.repo, { branch: still.base });
    return read !== undefined && failsOnBase(read, still.check, still.sha);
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
