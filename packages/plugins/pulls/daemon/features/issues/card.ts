/**
 * Making a Board card from an issue. The issue's address is the card's one `docs` link: that link is what says "this issue
 * has a card", so it is read back from the board (never kept anywhere else) and an issue is not offered twice.
 */
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { CardCreateRequestSchema, MAX_BOARD_PAGE, MAX_TASK_SUMMARY_LENGTH } from '@ferretry/plugin-board/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { IssueDetail } from '../../../contract/index.ts';
import { cardKey, issueUrl } from './map.ts';
import type { CardIndex } from './read.ts';

export type BoardReader = Pick<BoardApi, 'cardsPage' | 'create'>;
export type HolderFerrets = Pick<FerretsApi, 'list' | 'workFolder'>;

/** Pages of the board read to find a project's issue cards: 2,000 cards is more than a project's board holds. */
const CARD_PAGES = 4;

/** The cards of one project's board that carry an issue address, by that address. Dropped cards free their issue. */
export async function cardIndex(board: Pick<BoardApi, 'cardsPage'> | undefined, project: string): Promise<CardIndex> {
  const found = new Map<string, string>();
  if (board === undefined) return found;
  let cursor: string | undefined;
  for (let page = 0; page < CARD_PAGES; page += 1) {
    const read = await board.cardsPage({
      project: project as never,
      state: 'all',
      limit: MAX_BOARD_PAGE,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const card of read.cards) {
      if (card.dropped !== null) continue;
      for (const link of card.links.docs) if (!found.has(cardKey(link))) found.set(cardKey(link), card.id);
    }
    if (read.nextCursor === null) break;
    cursor = read.nextCursor;
  }
  return found;
}

export interface Holder {
  readonly id: string;
  readonly name: string;
}

/**
 * The live ferret that holds a new card: Board needs a ferret to own a card the person asks for. A ferret stamped with this
 * project comes first, then one working inside its folder; of those the first by name, so the same project always picks the
 * same one. Nobody: `undefined`, and no card is made.
 */
export async function holderOf(ferrets: HolderFerrets | undefined, project: ProjectInfo): Promise<Holder | undefined> {
  if (ferrets === undefined) return undefined;
  const live = await ferrets.list({ live: true });
  const root = project.path.replace(/\/+$/u, '');
  const candidates = live.filter(ferret => (ferret.projectId as string | undefined) === project.id);
  if (candidates.length === 0) {
    for (const ferret of live) {
      const folder = (await ferrets.workFolder(ferret.id).catch(() => undefined))?.folder;
      if (folder !== undefined && (folder === root || folder.startsWith(`${root}/`))) candidates.push(ferret);
    }
  }
  const first = [...candidates].sort((a, b) => (a.name as string).localeCompare(b.name as string))[0];
  return first === undefined ? undefined : { id: first.id as string, name: first.name as string };
}

/** At most five words (Board's rule for a title), at most 200 characters; an empty title reads `Issue #n`. */
export function cardTitle(issue: Pick<IssueDetail, 'title' | 'number'>): string {
  const words = issue.title.split(/\s+/u).filter(word => word !== '');
  const title = words.slice(0, 5).join(' ').slice(0, 200).trim();
  return title === '' ? `Issue #${String(issue.number)}` : title;
}

/** The Board request for an issue: a bug when GitHub labels it one, else a feature; public, since a person asked. */
export function cardRequest(issue: IssueDetail, project: string, holder: Holder) {
  const named = `${issue.repo.owner}/${issue.repo.name}#${String(issue.number)}`;
  const summary = issue.title.replace(/\s+/gu, ' ').trim().slice(0, MAX_TASK_SUMMARY_LENGTH);
  return CardCreateRequestSchema.parse({
    kind: issue.labels.some(label => label.name.toLowerCase() === 'bug') ? 'bug' : 'feature',
    title: cardTitle(issue),
    summary,
    ask: { text: `Look at GitHub issue ${named}: ${issue.title}`.slice(0, 2000), source: issue.url },
    context: `Made from the GitHub issue ${issue.url} (${issue.comments} comments).`,
    projectId: project,
    assignee: holder.id,
    // The key every lookup builds (the repository as the path names it), never GitHub's own spelling of the address.
    docs: [issueUrl(issue.repo, issue.number)],
    visibility: 'public',
  });
}
