/**
 * The "PR & CI" strip on a ferret's own screen (P12): the PR (opens the in-app PR page), its state, its review, its CI
 * word, the check counts and the names of the red jobs. A state is never told by colour alone: each carries a word and
 * an icon. On a phone the pieces wrap onto lines and nothing widens the page. The red line names at most {@link SHOWN_RED}
 * jobs, each cut with an ellipsis, then "+N more" (a link to the PR's CI tab); the whole strip has a height cap and scrolls
 * inside it, so a red main never pushes the conversation or the composer off a phone.
 */
import { hasSidePanelListener, requestSidePanel, useFerretWorkspace, useScreenHref } from '@ferretry/app';
import { Badge, RouteLink } from '@ferretry/app/ui';
import type { BadgeTone } from '@ferretry/app/ui';
import { GitPullRequest } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { CiState, FerretPull } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { CiStatus } from '../../../contract/wire.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import { setOpenPull } from '../project-side/open-pr.ts';
import { CI_ROW_WORDS } from '../list/model.ts';
import { REVIEW_WORDS } from '../pr-page/format.ts';

/** The most red job names the strip draws; the rest are counted. */
const SHOWN_RED = 2;

type Pull = Extract<FerretPull, { outcome: 'pull' }>;

const CI_STATUS: Readonly<Record<CiState, CiStatus | undefined>> = {
  none: undefined,
  queued: 'queued',
  running: 'running',
  passing: 'passed',
  failing: 'failed',
  cancelled: 'cancelled',
};
const REVIEW_TONE: Readonly<Record<Pull['review'], BadgeTone>> = {
  none: 'pend',
  review_required: 'warn',
  approved: 'ok',
  changes_requested: 'err',
};
const STATE_TONE: Readonly<Record<Pull['state'], BadgeTone>> = { open: 'accent', merged: 'ok', closed: 'pend' };

export interface FerretPrStripProps {
  /** The ferret the strip stands in: with it (and a side panel listening) a press opens the PR beside the chat. */
  readonly ferret?: string | undefined;
  readonly daemon: string | undefined;
  readonly pull: Pull;
  readonly onOpen?: (to: string) => void;
}

export function FerretPrStrip({ daemon, ferret, pull, onOpen }: FerretPrStripProps) {
  const hrefOf = useScreenHref();
  const to =
    daemon === undefined
      ? undefined
      : hrefOf(daemon, 'pulls', 'pull', {
          project: pull.project,
          repo: repoSegment(pull.repo),
          number: String(pull.number),
        });
  const ciTab =
    daemon === undefined
      ? undefined
      : hrefOf(daemon, 'pulls', 'pull-ci', {
          project: pull.project,
          repo: repoSegment(pull.repo),
          number: String(pull.number),
        });
  const ci = CI_STATUS[pull.ci];
  const { checks } = pull;
  /** Red jobs the line does not name: past the first {@link SHOWN_RED}, and past the ones the answer carried. */
  const unnamed = Math.max(checks.failed, pull.failedJobs.length) - Math.min(pull.failedJobs.length, SHOWN_RED);
  /**
   * A plain press opens the PR beside the chat, where a side panel (or the phone's sheet) listens. A new-tab press, a middle
   * press, a copied address, or a page with no side panel stays the link it is and goes to the whole page.
   */
  // The press is taken only where this workspace HAS the panel in its layout; a layout without it keeps the link.
  const workspace = useFerretWorkspace();
  const openBeside = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (daemon === undefined || ferret === undefined || !hasSidePanelListener(daemon, ferret)) return;
    if (workspace === null || !workspace.shows('project-side')) return;
    event.preventDefault();
    setOpenPull(
      daemon,
      ferret,
      {
        project: pull.project,
        owner: pull.repo.owner,
        name: pull.repo.name,
        number: pull.number,
      },
      { byPress: true },
    );
    requestSidePanel({ daemon, ferret, panelId: 'project-side' });
  };
  const label = (
    <>
      <GitPullRequest aria-hidden="true" size={14} />
      <span className="font-medium">PR #{pull.number}</span>
    </>
  );
  return (
    <section
      aria-label="This ferret's PR and CI"
      className="flex max-h-[30vh] min-w-0 flex-wrap items-center gap-x-sm gap-y-xs overflow-y-auto px-control-x py-1 text-meta text-muted"
      data-ferret-pr={pull.number}
    >
      {to === undefined ? (
        <span className="inline-flex items-center gap-1 text-fg">{label}</span>
      ) : (
        <RouteLink
          className="inline-flex items-center gap-1 text-fg no-underline hover:underline"
          {...(onOpen === undefined ? { onClick: openBeside } : { onNavigate: onOpen })}
          to={to}
        >
          {label}
        </RouteLink>
      )}
      <Badge data-ferret-pr-state={pull.state} tone={STATE_TONE[pull.state]}>
        {pull.state}
      </Badge>
      {pull.review !== 'none' && (
        <Badge data-ferret-pr-review={pull.review} tone={REVIEW_TONE[pull.review]}>
          {REVIEW_WORDS[pull.review]}
        </Badge>
      )}
      <span
        className={`inline-flex items-center gap-1 font-medium ${ci === undefined ? 'text-faint' : STATUS_TEXT[ci]}`}
        data-ferret-pr-ci={pull.ci}
      >
        {ci !== undefined && <StatusIcon size={14} status={ci} />}
        {CI_ROW_WORDS[pull.ci]}
      </span>
      {checks.total > 0 && (
        <span data-ferret-pr-checks="">
          {checks.passed} passed · {checks.failed} failed · {checks.running + checks.queued} waiting
        </span>
      )}
      {pull.failedJobs.length > 0 && (
        <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-xs text-err" data-ferret-pr-failed="">
          <span>Red:</span>
          {pull.failedJobs.slice(0, SHOWN_RED).map(job => (
            <span
              className="inline-block max-w-[12rem] truncate align-bottom"
              data-ferret-pr-job=""
              key={job.id}
              title={job.name}
            >
              {job.name}
            </span>
          ))}
          {unnamed > 0 &&
            (ciTab === undefined ? (
              <span data-ferret-pr-more="">+{unnamed} more</span>
            ) : (
              <RouteLink className="text-err underline" data-ferret-pr-more="" onNavigate={onOpen} to={ciTab}>
                +{unnamed} more
              </RouteLink>
            ))}
        </span>
      )}
    </section>
  );
}
