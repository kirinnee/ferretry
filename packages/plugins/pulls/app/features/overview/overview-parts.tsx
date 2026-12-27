/**
 * THE THREE PARTS PRs & CI GIVES THE OVERVIEW AND THE PANEL BESIDE A CHAT (hook `projects.overview-parts`): repositories, open PRs and
 * latest. `wide` is the Overview; `narrow` is the phone and the side panel (rows, at most 5 a part, then "All"). The words and the facts
 * are `repoFacts`' alone; nothing here asks GitHub anything (it reads the one kept overview, passively).
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink, useNow } from '@ferretry/app/ui';
import { useState } from 'react';
import type { WatchedPull, WatchedRepo } from '../../../contract/index.ts';
import { NO_COMMITS_WORD, NO_RELEASE_WORD } from '../../../contract/repo-facts.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { CI_STATUS } from '../list/pull-row.tsx';
import { agoLabel } from '../list/model.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import { useStoredOverview } from '../list/use-stored-overview.ts';
import {
  latestOf,
  type OverviewLayout,
  openPullsOf,
  openTotal,
  orderedRepos,
  pullsShown,
  pullWord,
  type RepoCardModel,
  repoShape,
  totalWord,
} from './overview-model.ts';

export interface OverviewPartProps {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
  readonly layout: OverviewLayout;
  readonly onNavigate: (to: string) => void;
  readonly nowMs?: number;
}

const nameOf = (repo: WatchedRepo['repo']): string => `${repo.owner}/${repo.name}`;

/** One reading of this project's watch, or the sentence that stands in its place. */
function useProjectView(client: PullsClient, project: string) {
  const { reading } = useStoredOverview(client, 'passive');
  if (reading.status === 'loading') return { sentence: <Loading kind="bar" label="Reading…" /> } as const;
  if (reading.status === 'failed')
    return {
      sentence: (
        <p className="m-0 text-meta text-warn" role="status">
          Could not read: {reading.message}
        </p>
      ),
    } as const;
  const view = reading.overview.projects.find(each => each.project === project);
  return view === undefined
    ? ({ sentence: <p className="m-0 text-meta text-muted">This daemon does not list this project yet.</p> } as const)
    : ({ view, stale: reading.stale } as const);
}

const Part = ({ title, id, children }: { title: string; id: string; children: React.ReactNode }) => (
  <section aria-label={title} className="kt-panel grid min-w-0 gap-sm p-panel" data-overview-part={id}>
    <h2 className="m-0 text-title font-semibold text-fg">{title}</h2>
    {children}
  </section>
);

/** CI of main: sign AND word. In a row the sign stands alone (the word is spoken for it). */
function CiMark({ model, signOnly }: { readonly model: RepoCardModel; readonly signOnly: boolean }) {
  const { facts } = model;
  const status = facts.ci.code === 'not-read' ? undefined : CI_STATUS[facts.ci.code];
  const unread = facts.unread;
  return (
    <span
      className={`inline-flex items-center gap-1 text-meta font-medium ${status === undefined ? 'text-warn' : STATUS_TEXT[status]}`}
      data-repo-ci={facts.ci.code}
    >
      {status !== undefined && <StatusIcon status={status} />}
      {signOnly ? <span className="sr-only">{facts.ci.word}</span> : <span>{facts.ci.word}</span>}
      {unread !== undefined && !signOnly && <span className="text-warn">Not read since {unread.since}</span>}
    </span>
  );
}

function RepoCard({
  model,
  project,
  daemon,
  nowMs,
  onNavigate,
  row,
}: {
  readonly model: RepoCardModel;
  readonly project: string;
  readonly daemon: string;
  readonly nowMs: number;
  readonly onNavigate: (to: string) => void;
  readonly row: boolean;
}) {
  const { facts, repo } = model;
  const to = `${projectPagePath(daemon, project)}?tab=prs&repo=${encodeURIComponent(repoSegment(repo.repo))}`;
  const commit =
    facts.mainState === 'empty' ? (
      NO_COMMITS_WORD
    ) : facts.commit === undefined ? null : (
      <>
        <bdi>{facts.commit.line}</bdi> · {facts.commit.by === undefined ? '' : `${facts.commit.by}, `}
        {agoLabel(nowMs, facts.commit.at)}
      </>
    );
  return (
    <RouteLink
      className={`grid min-w-0 gap-1 no-underline ${row ? 'px-control-x py-row-y' : 'kt-panel p-panel'}`}
      data-repo-card={nameOf(repo.repo)}
      onNavigate={onNavigate}
      to={to}
    >
      <span className="flex min-w-0 items-center justify-between gap-xs">
        <span className="min-w-0 truncate text-ui font-semibold text-fg">{nameOf(repo.repo)}</span>
        <CiMark model={model} signOnly={row} />
      </span>
      {!row && commit !== null && (
        <span className="min-w-0 text-meta text-muted [overflow-wrap:anywhere]">{commit}</span>
      )}
      <span className="flex min-w-0 flex-wrap gap-x-sm text-meta text-muted">
        <span>
          {facts.openPulls === 1 ? '1 PR' : `${facts.openPulls} PRs`}
          {facts.failingPulls > 0 && <span className="text-err"> · {facts.failingPulls} fail</span>}
        </span>
        {!row && facts.releaseState === 'empty' && <span>{NO_RELEASE_WORD}</span>}
        {!row && facts.release !== undefined && <span>{facts.release.tag}</span>}
      </span>
    </RouteLink>
  );
}

export function OverviewRepositories({ client, daemon, project, layout, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project);
  const now = useNow(nowMs);
  const [expanded, setExpanded] = useState(false);
  if ('sentence' in read) return <>{read.sentence}</>;
  const models = orderedRepos(read.view.repos);
  const shape = repoShape(models.length, layout, expanded);
  if (shape.form === 'none') return null;
  const shown = models.slice(0, shape.shown);
  const card = (model: RepoCardModel, row: boolean) => (
    <RepoCard daemon={daemon} model={model} nowMs={now} onNavigate={onNavigate} project={project} row={row} />
  );
  return (
    <Part
      id="repositories"
      title={shape.form === 'one' ? nameOf(models[0]?.repo.repo as WatchedRepo['repo']) : 'Repositories'}
    >
      {read.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Could not refresh ({read.stale}). These are the last facts that were read.
        </p>
      )}
      {shape.form === 'rows' ? (
        <ul className="m-0 grid list-none divide-y divide-border-soft p-0">
          {shown.map(model => (
            <li className="flex min-w-0 flex-col" key={nameOf(model.repo.repo)}>
              {card(model, true)}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="m-0 grid list-none gap-sm p-0 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map(model => (
            <li className="flex min-w-0 flex-col" key={nameOf(model.repo.repo)}>
              {card(model, false)}
            </li>
          ))}
        </ul>
      )}
      {shape.hidden > 0 && (
        <button
          className="kt-btn kt-btn--sm min-h-[44px] w-fit"
          data-overview-all="repositories"
          onClick={() => setExpanded(true)}
          type="button"
        >
          All {models.length}
        </button>
      )}
    </Part>
  );
}

function PullLine({
  daemon,
  project,
  repo,
  pull,
  nowMs,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly repo: WatchedRepo['repo'];
  readonly pull: WatchedPull;
  readonly nowMs: number;
  readonly onNavigate: (to: string) => void;
}) {
  const hrefOf = useScreenHref();
  const to = hrefOf(daemon, 'pulls', 'pull', { project, repo: repoSegment(repo), number: String(pull.number) });
  const status = CI_STATUS[pull.ci];
  const word = pullWord(pull);
  return (
    <li className="flex min-w-0" data-overview-pull={pull.number}>
      <RouteLink
        className="flex min-h-[44px] min-w-0 flex-1 items-start gap-xs px-control-x py-row-y no-underline"
        onNavigate={onNavigate}
        to={to ?? `${projectPagePath(daemon, project)}?tab=prs`}
      >
        <span className="mt-0.5 shrink-0" data-pull-ci={pull.ci}>
          {status === undefined ? <span className="sr-only">No CI</span> : <StatusIcon status={status} />}
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="min-w-0 text-ui font-medium text-fg [overflow-wrap:anywhere]">
            <bdi>{pull.title}</bdi>
          </span>
          <span className="min-w-0 text-meta text-muted [overflow-wrap:anywhere]">
            {nameOf(repo)}, #{pull.number}, <bdi>{pull.author.login}</bdi>, {agoLabel(nowMs, pull.updatedAt)}
          </span>
        </span>
        {word !== undefined && <span className="shrink-0 text-meta text-muted">{word}</span>}
      </RouteLink>
    </li>
  );
}

export function OverviewOpenPulls({ client, daemon, project, layout, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project);
  const now = useNow(nowMs);
  if ('sentence' in read) return <>{read.sentence}</>;
  const all = openPullsOf(read.view);
  const shown = all.slice(0, pullsShown(layout));
  return (
    <Part id="open-prs" title="Open PRs">
      {all.length === 0 ? (
        <p className="m-0 text-meta text-muted">No open PRs.</p>
      ) : (
        <ul className="m-0 grid list-none divide-y divide-border-soft p-0">
          {shown.map(({ repo, pull }) => (
            <PullLine
              daemon={daemon}
              key={`${nameOf(repo)}#${pull.number}`}
              nowMs={now}
              onNavigate={onNavigate}
              project={project}
              pull={pull}
              repo={repo}
            />
          ))}
        </ul>
      )}
      {all.length > shown.length && (
        <RouteLink
          className="kt-btn kt-btn--sm min-h-[44px] w-fit no-underline"
          data-overview-all="open-prs"
          onNavigate={onNavigate}
          to={`${projectPagePath(daemon, project)}?tab=prs`}
        >
          All {totalWord(openTotal(read.view.repos))}
        </RouteLink>
      )}
    </Part>
  );
}

export function OverviewLatest({ client, daemon, project, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project);
  const now = useNow(nowMs);
  if ('sentence' in read) return <>{read.sentence}</>;
  const items = latestOf(read.view.repos);
  if (items.length === 0) return null;
  return (
    <Part id="latest" title="Latest">
      <ul className="m-0 grid list-none gap-xs p-0">
        {items.map(item => (
          <li className="min-w-0 text-meta" key={`${item.kind}|${nameOf(item.repo)}|${item.at}|${item.text}`}>
            <RouteLink
              className="grid min-w-0 gap-0.5 no-underline"
              onNavigate={onNavigate}
              to={`${projectPagePath(daemon, project)}?tab=${item.kind === 'release' ? 'releases' : 'ci'}`}
            >
              <span className="min-w-0 text-ui text-fg [overflow-wrap:anywhere]">
                <bdi>{item.kind === 'release' ? `Release ${item.text}` : item.text}</bdi>
              </span>
              <span className="min-w-0 text-muted">
                {nameOf(item.repo)} · {item.by === undefined ? '' : `${item.by}, `}
                {agoLabel(now, item.at)}
              </span>
            </RouteLink>
          </li>
        ))}
      </ul>
    </Part>
  );
}
