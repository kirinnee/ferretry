/**
 * The "PR & CI" strip on a ferret's own screen (P12): the PR (opens the in-app PR page), its state, its review, its CI
 * word, the check counts and the names of the red jobs. A state is never told by colour alone: each carries a word and
 * an icon. On a phone the pieces wrap onto lines; nothing widens the page (job names break anywhere).
 */
import { useScreenHref } from '@ferretry/app';
import { Badge, RouteLink } from '@ferretry/app/ui';
import type { BadgeTone } from '@ferretry/app/ui';
import { GitPullRequest } from 'lucide-react';
import type { CiState, FerretPull } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { CiStatus } from '../../../contract/wire.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import { CI_ROW_WORDS } from '../list/model.ts';
import { REVIEW_WORDS } from '../pr-page/format.ts';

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
  readonly daemon: string | undefined;
  readonly pull: Pull;
  readonly onOpen?: (to: string) => void;
}

export function FerretPrStrip({ daemon, pull, onOpen }: FerretPrStripProps) {
  const hrefOf = useScreenHref();
  const to =
    daemon === undefined
      ? undefined
      : hrefOf(daemon, 'pulls', 'pull', {
          project: pull.project,
          repo: repoSegment(pull.repo),
          number: String(pull.number),
        });
  const ci = CI_STATUS[pull.ci];
  const { checks } = pull;
  const label = (
    <>
      <GitPullRequest aria-hidden="true" size={14} />
      <span className="font-medium">PR #{pull.number}</span>
    </>
  );
  return (
    <section
      aria-label="This ferret's PR and CI"
      className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs px-control-x py-1 text-meta text-muted"
      data-ferret-pr={pull.number}
    >
      {to === undefined ? (
        <span className="inline-flex items-center gap-1 text-fg">{label}</span>
      ) : (
        <RouteLink
          className="inline-flex items-center gap-1 text-fg no-underline hover:underline"
          onNavigate={onOpen ?? (() => undefined)}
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
        <span className="min-w-0 text-err [overflow-wrap:anywhere]" data-ferret-pr-failed="">
          Red: {pull.failedJobs.map(job => job.name).join(', ')}
          {checks.failed > pull.failedJobs.length ? ` +${checks.failed - pull.failedJobs.length} more` : ''}
        </span>
      )}
    </section>
  );
}
