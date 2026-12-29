/**
 * THE PROJECT PAGE'S PRs HOOKS, drawn over the one kept overview reading of a daemon (`overview-store.ts`):
 *  - `ProjectRuns` is the CI tab: main of every repository on top, then every commit's runs (one row per commit and branch,
 *    its worst state), newest first; a press opens the worst run's CI page.
 *  - `ProjectChecksSource` is the "needs you" strip's source: how many of the owner's PRs are red, and where a tap goes.
 *    It reads PASSIVELY (the snapshot without marking the watch as viewed), so opening a project never makes the watcher look
 *    at quiet repositories more often and costs no GitHub call.
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink, SelectBox, useNow } from '@ferretry/app/ui';
import { useEffect, useMemo, useState } from 'react';
import { CI_NOT_READ, NO_COMMITS_WORD, runMinutes, type CiState, type RepoRef } from '../../../contract/index.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import type { PullsClient } from '../../lib/client.ts';
import { currentAddress } from './list-url.ts';
import { localTime } from '../pr-page/format.ts';
import { CI_STATUS } from './pull-row.tsx';
import {
  ageWords,
  type CiCommitRow,
  type CiMainCard,
  type CiStateFilter,
  type ChecksReading,
  checksReading,
  ciTab,
  readCiScope,
  repoName,
  rowWord,
  runningMinutes,
  withCiScope,
} from './project-ci-model.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { needsOf, openTotal } from '../overview/overview-model.ts';
import { RefusedRepos } from './refused-repos.tsx';
import { useStoredOverview } from './use-stored-overview.ts';

interface Props {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
}

export function ProjectRuns({
  client,
  daemon,
  project,
  onNavigate,
  nowMs,
}: Props & { readonly onNavigate: (to: string) => void; readonly nowMs?: number }) {
  // A tab the person opened keeps its last good rows across tab changes, reads only while it is open and visible, and is an
  // active screen: it reads the one kept overview, and keeps the watch at its faster pace like the PR screens.
  const { reading } = useStoredOverview(client, 'active', project);
  const hrefOf = useScreenHref();
  const now = useNow(nowMs);
  // Which commit rows are open in place (a press opens one; a second press closes it).
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  if (reading.status === 'loading') return <Loading kind="bar" label="Reading this project’s CI…" />;
  if (reading.status === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status">
        Could not read CI: {reading.message}
      </p>
    );
  const view = reading.overview.projects.find(each => each.project === project);
  const { pathname, search } = currentAddress();
  const scope = readCiScope(search);
  const tab = view === undefined ? undefined : ciTab(view, scope);
  const runHref = (repo: RepoRef, runId: number): string | undefined =>
    hrefOf(daemon, 'pulls', 'ci-run', { project, repo: repoSegment(repo), runId: String(runId) });
  const toggle = (key: string): void =>
    setOpen(held => {
      const next = new Set(held);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const chips: readonly { readonly key: CiStateFilter | undefined; readonly label: string }[] =
    tab === undefined
      ? []
      : [
          { key: undefined, label: 'All' },
          { key: 'running', label: `Running ${tab.counts.running}` },
          { key: 'failed', label: `Failed ${tab.counts.failed}` },
        ];
  return (
    <section aria-label="CI" className="grid gap-md">
      {reading.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Couldn’t refresh ({reading.stale}). This is the last list that was read.
        </p>
      )}
      {tab === undefined || tab.mains.length === 0 ? (
        <>
          {view?.unreadable !== undefined && <RefusedRepos refused={view.unreadable} scope="runs" />}
          <p className="m-0 text-meta text-muted" data-runs-empty={view?.unreadable === undefined ? 'none' : 'refused'}>
            {view?.unreadable === undefined
              ? 'No repository is watched here yet.'
              : 'No repository could be read, so there are no runs to show.'}
          </p>
        </>
      ) : (
        <>
          <h2 className="m-0 text-title font-semibold text-fg">On main</h2>
          <ul className={PANEL} data-ci-mains="">
            {tab.mains.map(card => (
              <MainRow
                card={card}
                href={card.row === undefined ? undefined : runHref(card.repo, card.row.open.id)}
                key={repoName(card.repo)}
                now={now}
                onNavigate={onNavigate}
                open={card.row !== undefined && open.has(card.row.key)}
                runHref={runHref}
                toggle={toggle}
              />
            ))}
          </ul>
          <div className="grid min-w-0 gap-xs sm:flex sm:flex-wrap sm:items-center" data-ci-filters="">
            <div aria-label="Show" className="flex min-w-0 flex-wrap gap-xs" role="toolbar">
              {chips.map(chip => (
                <button
                  aria-pressed={chip.key === scope.state}
                  className="kt-tab !px-xs min-w-0"
                  data-ci-chip={chip.key ?? 'all'}
                  key={chip.label}
                  onClick={() => onNavigate(withCiScope(pathname, search, { state: chip.key }))}
                  type="button"
                >
                  {chip.label}
                </button>
              ))}
            </div>
            <div className="grid min-w-0 grid-cols-2 gap-xs sm:ml-auto sm:w-[28rem]" data-ci-menus="">
              <SelectBox
                className="min-w-0"
                label="Repository"
                onChange={repo =>
                  onNavigate(withCiScope(pathname, search, { repo: repo === '' ? undefined : repo, branch: undefined }))
                }
                options={[
                  { value: '', label: 'All repositories' },
                  ...tab.repos.map(each => ({ value: each, label: each })),
                ]}
                value={scope.repo ?? ''}
              />
              <SelectBox
                className="min-w-0"
                label="Branch"
                onChange={branch =>
                  onNavigate(withCiScope(pathname, search, { branch: branch === '' ? undefined : branch }))
                }
                options={[
                  { value: '', label: 'All branches' },
                  ...tab.branches.map(each => ({ value: each, label: each })),
                ]}
                value={scope.branch ?? ''}
              />
            </div>
          </div>
          {tab.rows.length === 0 ? (
            <p className="m-0 text-meta text-muted" data-runs-empty="">
              No run to show.
            </p>
          ) : (
            <ul className={PANEL} data-project-runs="">
              {tab.rows.map(row => (
                <CommitRow
                  href={runHref(row.repo, row.open.id)}
                  key={row.key}
                  now={now}
                  onNavigate={onNavigate}
                  open={open.has(row.key)}
                  row={row}
                  runHref={runHref}
                  toggle={toggle}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** ONE panel with quiet rows and a line between them (never a bar for each row). */
const PANEL =
  'm-0 grid list-none overflow-hidden rounded-panel border border-border-strong bg-surface-2 p-0 divide-y divide-border';
const ROW = 'flex min-h-[44px] w-full min-w-0 items-center gap-sm px-panel py-2 text-left no-underline';

type RunHref = (repo: RepoRef, runId: number) => string | undefined;

/** The sign at the left of a row (an icon with its own shape), then a title and a second line, then ONE word at the right. */
function RowFace({
  ci,
  title,
  line,
  age,
  word,
  warn = false,
}: {
  readonly ci: CiState;
  readonly title: string;
  readonly line: string;
  /** When it happened ("47 min ago"): drawn after the line and never cut by it. */
  readonly age?: string;
  readonly word: string;
  readonly warn?: boolean;
}) {
  const status = CI_STATUS[ci];
  return (
    <>
      <span
        className={`inline-flex w-5 shrink-0 justify-center ${status === undefined ? 'text-faint' : STATUS_TEXT[status]}`}
      >
        {status !== undefined && <StatusIcon status={status} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-ui font-medium text-fg">
          <bdi>{title}</bdi>
        </span>
        <span className="flex min-w-0 text-meta text-muted">
          <span className="min-w-0 truncate">
            <bdi>{line}</bdi>
          </span>
          {age !== undefined && <span className="shrink-0 whitespace-pre"> · {age}</span>}
        </span>
      </span>
      <span
        className={`shrink-0 text-meta font-medium ${warn ? 'text-warn' : status === undefined ? 'text-faint' : STATUS_TEXT[status]}`}
        data-run-ci={ci}
      >
        {word}
      </span>
    </>
  );
}

/** The workflows of an open commit: each with its own sign, word and minutes, each a link to its own run. */
function Workflows({
  row,
  now,
  onNavigate,
  runHref,
}: {
  readonly row: CiCommitRow;
  readonly now: number;
  readonly onNavigate: (to: string) => void;
  readonly runHref: RunHref;
}) {
  return (
    <ul className="m-0 grid list-none p-0" data-ci-workflows="">
      {row.workflows.map(run => {
        const to = runHref(row.repo, run.id);
        const word = rowWord(
          run.ci,
          run.ci === 'running' || run.ci === 'queued' ? undefined : runMinutes(run),
          runningMinutes([run], now),
        );
        const face = <RowFace ci={run.ci} line={run.event} title={run.name} word={word} />;
        return (
          <li className="flex min-w-0 bg-surface-1 pl-sm" data-ci-workflow={run.id} key={run.id}>
            {to === undefined ? (
              <div className={ROW}>{face}</div>
            ) : (
              <RouteLink className={ROW} onNavigate={onNavigate} to={to}>
                {face}
              </RouteLink>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One repository on main: its newest commit and the one word. A press opens the newest commit's workflows in place. */
function MainRow({
  card,
  href,
  now,
  onNavigate,
  open,
  runHref,
  toggle,
}: {
  readonly card: CiMainCard;
  readonly href: string | undefined;
  readonly now: number;
  readonly onNavigate: (to: string) => void;
  readonly open: boolean;
  readonly runHref: RunHref;
  readonly toggle: (key: string) => void;
}) {
  const { facts, repo, row } = card;
  const unread = facts.unread;
  const code = unread !== undefined || facts.ci.code === 'not-read' ? 'none' : facts.ci.code;
  const ago =
    facts.ci.commitsAgo === undefined
      ? ''
      : `, ${facts.ci.commitsAgo} commit${facts.ci.commitsAgo === 1 ? '' : 's'} ago`;
  const word =
    unread !== undefined
      ? `Not read since ${localTime(unread.since)}`
      : facts.ci.code === 'not-read'
        ? CI_NOT_READ
        : `${rowWord(code, row?.ci === code ? row.minutes : undefined, row === undefined ? 1 : runningMinutes(row.workflows, now))}${ago}`;
  const line =
    facts.mainState === 'empty'
      ? NO_COMMITS_WORD
      : facts.commit === undefined
        ? (facts.branch ?? '')
        : facts.commit.line;
  const age = facts.commit === undefined || facts.mainState === 'empty' ? undefined : ageWords(now, facts.commit.at);
  const face = (
    <RowFace age={age} ci={code} line={line} title={repoName(repo)} warn={unread !== undefined} word={word} />
  );
  const single = row !== undefined && row.workflows.length === 1;
  return (
    <li className="grid min-w-0" data-ci-main={repoName(repo)}>
      {row === undefined ? (
        <div className={ROW}>{face}</div>
      ) : single && href !== undefined ? (
        <RouteLink className={ROW} onNavigate={onNavigate} to={href}>
          {face}
        </RouteLink>
      ) : (
        <button aria-expanded={open} className={ROW} onClick={() => toggle(row.key)} type="button">
          {face}
        </button>
      )}
      {open && row !== undefined && <Workflows now={now} onNavigate={onNavigate} row={row} runHref={runHref} />}
    </li>
  );
}

/** One commit of one branch: its workflows as a single row, worst state first. A press opens it in place, or goes to the run when there is one. */
function CommitRow({
  row,
  href,
  now,
  onNavigate,
  open,
  runHref,
  toggle,
}: {
  readonly row: CiCommitRow;
  readonly href: string | undefined;
  readonly now: number;
  readonly onNavigate: (to: string) => void;
  readonly open: boolean;
  readonly runHref: RunHref;
  readonly toggle: (key: string) => void;
}) {
  const where = row.pr === undefined ? row.branch : `#${row.pr}`;
  const face = (
    <RowFace
      ci={row.ci}
      age={ageWords(now, row.updatedAt)}
      line={`${row.repo.name} · ${where}`}
      title={row.title}
      word={rowWord(row.ci, row.minutes, runningMinutes(row.workflows, now))}
    />
  );
  return (
    <li className="grid min-w-0" data-run-row={row.key} data-on-main={row.onMain ? '' : undefined}>
      {row.workflows.length === 1 && href !== undefined ? (
        <RouteLink className={ROW} onNavigate={onNavigate} to={href}>
          {face}
        </RouteLink>
      ) : (
        <button aria-expanded={open} className={ROW} onClick={() => toggle(row.key)} type="button">
          {face}
        </button>
      )}
      {open && <Workflows now={now} onNavigate={onNavigate} row={row} runHref={runHref} />}
    </li>
  );
}

/**
 * Draws nothing; says which of four it is (ready, failed, hidden, loading) and NAMES what needs the person in this project: a repository
 * whose CI of main fails ("checkout: CI fails on main") and a PR that waits for the person's Yes ("#118 needs your Yes to merge"). Only what a
 * press really solves or shows; a red PR check is not in it. Facts and words are `repoFacts`' and `waitsForYes`.
 */
export function ProjectChecksSource({
  client,
  daemon,
  project,
  report,
}: Props & { readonly report: (reading: ChecksReading) => void }) {
  const { reading } = useStoredOverview(client, 'passive');
  const hrefOf = useScreenHref();
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  const items = useMemo(
    () =>
      view === undefined
        ? []
        : needsOf(view.repos, {
            ci: `${projectPagePath(daemon, project)}?tab=ci`,
            pull: (repo, number) =>
              hrefOf(daemon, 'pulls', 'pull', { project, repo: repoSegment(repo), number: String(number) }) ??
              `${projectPagePath(daemon, project)}?tab=prs`,
          }),
    [view, daemon, project, hrefOf],
  );
  const to = `${projectPagePath(daemon, project)}?tab=prs`;
  const told = useMemo(() => checksReading(reading, { count: items.length, to, items }), [reading, items, to]);
  useEffect(() => {
    report(told);
  }, [report, told]);
  return null;
}

/** The number at PRs in the tab row: this project's open PRs as the watch holds them, passively (no GitHub call, no pace change). */
export function ProjectPrCountSource({
  client,
  daemon,
  project,
  report,
}: Props & { readonly report: (reading: ChecksReading) => void }) {
  const { reading } = useStoredOverview(client, 'passive');
  const view =
    reading.status === 'ready' ? reading.overview.projects.find(each => each.project === project) : undefined;
  const total = view === undefined ? { count: 0, more: false } : openTotal(view.repos);
  const { count, more } = total;
  const to = `${projectPagePath(daemon, project)}?tab=prs`;
  const told = useMemo(() => checksReading(reading, { count, to, more }), [reading, count, more, to]);
  useEffect(() => {
    report(told);
  }, [report, told]);
  return null;
}
