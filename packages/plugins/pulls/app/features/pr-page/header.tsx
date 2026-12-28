import { Badge, ContextMenu, ExternalLink, type MenuAnchor, VisibleText } from '@ferretry/app/ui';
import { ArrowLeft, Ellipsis, ExternalLink as ExternalIcon, RefreshCw, SquareArrowOutUpRight } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { safeGithubUrl } from '../threads/place.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import { CI_STATUS } from '../list/pull-row.tsx';
import { agoLabel, CI_ROW_WORDS } from '../list/model.ts';
import type { BadgeTone } from '@ferretry/app/ui';
import type { CiState, PullDetail } from '../../../contract/index.ts';
import { CI_WORDS, localTime, REVIEW_WORDS, STATE_WORDS } from './format.ts';
import { STAYS } from './way-back.tsx';

const MERGE_VERB: Readonly<Record<PullDetail['state'], string>> = {
  open: 'wants to merge',
  closed: 'wanted to merge',
  merged: 'merged',
};
const STATE_TONE: Readonly<Record<PullDetail['state'], BadgeTone>> = { open: 'ok', closed: 'err', merged: 'accent' };
const CI_TONE: Readonly<Record<CiState, BadgeTone>> = {
  none: 'pend',
  queued: 'pend',
  running: 'warn',
  passing: 'ok',
  failing: 'err',
  cancelled: 'pend',
};

/**
 * The same facts in the Project panel beside a chat, where every line counts: line 1 the way back, the title and one button
 * with three dots (Refresh, Open the whole page, Open at GitHub, each with its name); line 2 the CI sign and word from the
 * one set, where it is, who and how long ago, with what the person may do (`actions`: Merge, Review) at the right. The
 * branches, dates and counts and the review word are on the whole page.
 */
export function PullHeaderCompact({
  pull,
  now,
  onBack,
  onRefresh,
  refreshing,
  whole,
  actions,
}: {
  readonly pull: PullDetail;
  readonly now: number;
  readonly onBack: () => void;
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
  readonly whole: string;
  readonly actions: ReactNode;
}) {
  const state = pull.draft && pull.state === 'open' ? 'Draft' : pull.state === 'open' ? '' : STATE_WORDS[pull.state];
  const ci = CI_STATUS[pull.ci];
  const [menu, setMenu] = useState<MenuAnchor | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const icon = 'inline-flex size-control items-center justify-center rounded-control text-muted hover:text-fg';
  return (
    // No box of its own: line 1 stays for as long as the whole page scrolls, not only this header.
    <header className="contents" data-pull-compact="">
      <div className={`flex min-w-0 items-start gap-xs ${STAYS}`} data-pull-header="">
        <button
          aria-label="Back to the pull requests"
          className={icon}
          data-pull-back="list"
          onClick={onBack}
          title="Back to the pull requests"
          type="button"
        >
          <ArrowLeft aria-hidden="true" size={16} />
        </button>
        {/* Its first line stands level with the buttons beside it, whose height is the theme's and the pointer's. */}
        <h2 className="m-0 min-w-0 flex-1 break-words py-[calc((var(--control-h)_-_1lh)/2)] text-ui font-semibold leading-snug">
          <VisibleText text={pull.title} />
        </h2>
        <div>
          <button
            aria-expanded={menu !== undefined}
            aria-haspopup="menu"
            aria-label="More"
            className={icon}
            data-pull-more=""
            onClick={event => {
              const box = event.currentTarget.getBoundingClientRect();
              setMenu(current => (current === undefined ? { x: box.left, y: box.bottom, end: box.right } : undefined));
            }}
            ref={trigger}
            title="More"
            type="button"
          >
            <Ellipsis aria-hidden="true" size={16} />
          </button>
          <ContextMenu
            anchor={menu ?? { x: 0, y: 0 }}
            ariaLabel="More about this pull request"
            items={[
              {
                key: 'refresh',
                label: 'Refresh',
                icon: <RefreshCw aria-hidden="true" size={14} />,
                disabled: refreshing,
                onSelect: onRefresh,
              },
              {
                key: 'whole',
                label: 'Open the whole page',
                icon: <SquareArrowOutUpRight aria-hidden="true" size={14} />,
                onSelect: () => {
                  const link = document.createElement('a');
                  link.href = whole;
                  link.dataset.pullWhole = '';
                  document.body.append(link);
                  link.click();
                  link.remove();
                },
              },
              {
                key: 'github',
                label: 'Open at GitHub',
                icon: <ExternalIcon aria-hidden="true" size={14} />,
                onSelect: () => {
                  const url = safeGithubUrl(pull.url);
                  if (url !== undefined) window.open(url, '_blank', 'noopener,noreferrer');
                },
              },
            ]}
            onClose={() => setMenu(undefined)}
            open={menu !== undefined}
            triggerRef={trigger}
          />
        </div>
      </div>
      <div className="flex items-center gap-xs">
        <p className="m-0 min-w-0 flex-1 text-meta text-muted" data-pull-where="">
          <span
            className={`mr-xs inline-flex items-center gap-1 align-middle font-medium ${ci === undefined ? 'text-faint' : STATUS_TEXT[ci]}`}
            data-pull-ci={pull.ci}
          >
            {ci !== undefined && <StatusIcon size={14} status={ci} />}
            {CI_ROW_WORDS[pull.ci]}
          </span>
          {pull.repo.name} · #{pull.number} · <bdi>{pull.author.login}</bdi> · {agoLabel(now, pull.updatedAt)}
          {state === '' ? '' : ` · ${state}`}
        </p>
        <span className="flex shrink-0 items-center gap-xs">{actions}</span>
      </div>
    </header>
  );
}

/** The title, the state in words, who and when, the branches, and one line each for review and CI. */
export function PullHeader({ pull }: { readonly pull: PullDetail }) {
  const repo = `${pull.repo.owner}/${pull.repo.name}`;
  return (
    <header className="grid gap-xs border-b border-border-strong pb-panel" data-pull-header="">
      <p className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{repo}</p>
      <h1 className="m-0 break-words font-display text-display font-bold tracking-display">
        <VisibleText text={pull.title} /> <span className="font-normal text-muted">#{pull.number}</span>
      </h1>
      <div className="flex flex-wrap items-center gap-xs">
        <Badge
          data-pull-state={pull.state}
          tone={pull.draft && pull.state === 'open' ? 'pend' : STATE_TONE[pull.state]}
        >
          {pull.draft && pull.state === 'open' ? 'Draft' : STATE_WORDS[pull.state]}
        </Badge>
        <Badge
          data-pull-review={pull.review}
          tone={pull.review === 'changes_requested' ? 'err' : pull.review === 'approved' ? 'ok' : 'pend'}
        >
          {REVIEW_WORDS[pull.review]}
        </Badge>
        <Badge data-pull-ci={pull.ci} tone={CI_TONE[pull.ci]}>
          {CI_WORDS[pull.ci]}
        </Badge>
      </div>
      <p className="m-0 text-meta text-muted">
        <strong className="font-medium text-fg">
          <bdi>{pull.author.login}</bdi>
        </strong>{' '}
        {MERGE_VERB[pull.state]} <code>{pull.headRef}</code> into <code>{pull.baseRef}</code>
      </p>
      <p className="m-0 text-meta text-muted">
        Opened {localTime(pull.createdAt)} · updated {localTime(pull.updatedAt)}
        {pull.mergedAt === undefined ? '' : ` · merged ${localTime(pull.mergedAt)}`}
        {pull.mergedAt === undefined && pull.closedAt !== undefined ? ` · closed ${localTime(pull.closedAt)}` : ''}
      </p>
      <p className="m-0 text-meta text-muted">
        {pull.commits} {pull.commits === 1 ? 'commit' : 'commits'} · {pull.changedFiles}{' '}
        {pull.changedFiles === 1 ? 'file' : 'files'} · <span className="text-ok">+{pull.additions}</span>{' '}
        <span className="text-err">−{pull.deletions}</span>
        {pull.state !== 'open' || pull.requestedReviewers.length === 0
          ? ''
          : ` · review requested from ${pull.requestedReviewers.join(', ')}`}
      </p>
      <p className="m-0 text-meta">
        <ExternalLink href={pull.url}>Open on GitHub</ExternalLink>
      </p>
    </header>
  );
}
