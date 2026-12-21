import type { SitrepPr } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import type { PrLink } from '../../../contract/index.ts';

/**
 * The PR a lead's pack table shows for a task (today's `prOf`): the open — or not yet polled — one when there are
 * several, the newest linked one otherwise, and none for a task with no PR. Links are kept oldest first.
 */
export function prOf(prs: readonly PrLink[]): SitrepPr | undefined {
  const live = prs.filter(pr => pr.state === 'open' || pr.state === 'unknown');
  const pick = live.at(-1) ?? prs.at(-1);
  return pick === undefined
    ? undefined
    : {
        number: pick.number,
        url: pick.url,
        state: pick.state,
        draft: pick.draft,
        checks: pick.checks,
        // The times GitHub gave, so a reader can date a PR's own events (opened, merged) and never guess from another clock.
        ...(pick.createdAt === null || pick.createdAt === undefined ? {} : { openedAt: pick.createdAt as Instant }),
        ...(pick.mergedAt === null ? {} : { mergedAt: pick.mergedAt as Instant }),
      };
}
