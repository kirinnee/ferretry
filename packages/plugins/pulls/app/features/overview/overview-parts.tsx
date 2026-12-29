/**
 * THE THREE PARTS PRs & CI GIVES THE OVERVIEW AND THE PANEL BESIDE A CHAT (hook `projects.overview-parts`): repositories, open PRs and
 * latest. `wide` is the Overview (cards); `narrow` is the phone and the side panel (one block with lines between, at most 5 rows a part,
 * then "All"). Each part's heading stands on the page itself (22 px above it, 8 px to its block, the same for every part) with its one
 * quiet action at the right; under it stands ONE block (a box in a box costs width twice). Small facts are joined by " · ". The words
 * and the facts are `repoFacts`' alone; nothing here asks GitHub anything (it reads the one kept overview, passively).
 */
import { useScreenHref } from '@ferretry/app';
import { Loading, RouteLink, useNow } from '@ferretry/app/ui';
import { GitCommitHorizontal, Tag } from 'lucide-react';
import type { ReactNode } from 'react';
import type { WatchedPull, WatchedRepo, WatchedUnread } from '../../../contract/index.ts';
import { NO_COMMITS_WORD, NO_RELEASE_WORD } from '../../../contract/repo-facts.ts';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { projectPagePath } from '../../lib/paths.ts';
import { StatusIcon, STATUS_TEXT } from '../ci-run/ci-status.tsx';
import { agoLabel, EMPTY_WORDS, emptyReason } from '../list/model.ts';
import { CI_STATUS } from '../list/pull-row.tsx';
import { LINK_ACCOUNT_WORDS, LOCAL_ONLY_WORDS, unwatched } from '../list/local-repos.ts';
import { CUT_BY_BYTES_WORDS, readSoFar } from '../list/read-so-far.ts';
import { RefusedRepos } from '../list/refused-repos.tsx';
import { useStoredOverview } from '../list/use-stored-overview.ts';
import {
  latestOf,
  type OverviewLayout,
  openPullsOf,
  openTotal,
  orderedRepos,
  pullsShown,
  pullWord,
  pullWordTone,
  type RepoCardModel,
  repoLabel,
  repoShape,
  totalWord,
} from './overview-model.ts';
import { useOpenedList } from './use-opened-list.ts';

export interface OverviewPartProps {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
  readonly layout: OverviewLayout;
  readonly onNavigate: (to: string) => void;
  readonly nowMs?: number;
}

/**
 * One reading of this project's watch, or the sentence that stands in its place. Only ONE part speaks (the repositories): a read that
 * failed, is not here yet or names no such project is said once, never three times; the others draw nothing in its place.
 */
function useProjectView(client: PullsClient, project: string, speaks: boolean) {
  const { reading } = useStoredOverview(client, 'passive', project);
  if (!speaks && (reading.status !== 'ready' || !reading.overview.projects.some(each => each.project === project)))
    return { sentence: null } as const;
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
    : ({
        view,
        stale: reading.stale,
        local: reading.projects.get(project)?.local ?? [],
        noRepo: reading.projects.get(project)?.noRepo === true,
      } as const);
}

/** The quiet word at a heading's right: no line under it, and its press area is wider than the 24 px heading without pushing the block. */
const QUIET =
  "relative inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-meta text-muted no-underline hover:text-fg before:absolute before:-inset-x-2 before:-inset-y-[10px] before:content-['']";
const TONE = { warn: 'text-warn', err: 'text-err', muted: 'text-muted' } as const;

/** A part: its heading on the page (24 px high, 8 px above its block) with the one quiet action at the right, then the block under it. */
function Part({
  id,
  title,
  beside,
  action,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** Beside the title, small: the CI word of a project's one repository. */
  readonly beside?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-[8px]" data-overview-part={id}>
      <div className="flex h-[24px] min-w-0 items-center justify-between gap-sm">
        <h2 className="m-0 flex min-w-0 items-center gap-xs truncate text-title font-semibold leading-none text-fg">
          <span className="truncate">{title}</span>
          {beside}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const BLOCK = 'min-w-0 overflow-hidden rounded-panel border border-border-strong bg-surface-2';

/** CI of main: sign AND word; `signOnly` keeps the sign and speaks the word for it. */
function CiMark({ model, signOnly }: { readonly model: RepoCardModel; readonly signOnly: boolean }) {
  const { facts } = model;
  const status = facts.ci.code === 'not-read' ? undefined : CI_STATUS[facts.ci.code];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-meta font-medium ${status === undefined ? 'text-warn' : STATUS_TEXT[status]}`}
      data-repo-ci={facts.ci.code}
    >
      {status !== undefined && <StatusIcon status={status} />}
      {signOnly ? <span className="sr-only">{facts.ci.word}</span> : <span>{facts.ci.word}</span>}
    </span>
  );
}

const Fails = ({ count }: { readonly count: number }) => <span className="text-err">{count} fail</span>;

/** "4 PRs · 1 fail": the PRs and, only of them, how many fail. */
function PrFacts({ model }: { readonly model: RepoCardModel }) {
  const { facts } = model;
  return (
    <span className="min-w-0">
      {facts.openPulls === 1 ? '1 PR' : `${facts.openPulls} PRs`}
      {facts.failingPulls > 0 && (
        <>
          {' · '}
          <Fails count={facts.failingPulls} />
        </>
      )}
    </span>
  );
}

type EntryMode = 'card' | 'row' | 'one';

function RepoEntry({
  model,
  label,
  project,
  daemon,
  nowMs,
  onNavigate,
  mode,
  framed,
}: {
  readonly model: RepoCardModel;
  readonly label: string;
  readonly project: string;
  readonly daemon: string;
  readonly nowMs: number;
  readonly onNavigate: (to: string) => void;
  /** card: a repository with its facts; row: two lines on a phone with more than three; one: the project's only repository (no name line). */
  readonly mode: EntryMode;
  /** Its own box (wide cards) and not a line of the one block. */
  readonly framed: boolean;
}) {
  const { facts, repo } = model;
  const to = `${projectPagePath(daemon, project)}?tab=prs&repo=${encodeURIComponent(repoSegment(repo.repo))}`;
  const commitLine =
    facts.mainState === 'empty' ? (
      <span className="min-w-0 truncate text-meta text-muted">{NO_COMMITS_WORD}</span>
    ) : facts.commit === undefined ? null : (
      <span className={`min-w-0 truncate ${mode === 'row' ? 'text-meta text-muted' : 'text-ui text-fg'}`}>
        <bdi>{facts.commit.line}</bdi>
      </span>
    );
  const who =
    facts.commit === undefined ? null : (
      <span className="min-w-0 truncate text-meta text-muted">
        {facts.commit.by === undefined ? '' : `${facts.commit.by} · `}
        {agoLabel(nowMs, facts.commit.at)}
      </span>
    );
  const release =
    facts.releaseState === 'empty' ? (
      <span>{NO_RELEASE_WORD}</span>
    ) : (
      facts.release !== undefined && (
        <span className="truncate">
          {facts.release.tag}
          {facts.release.at === undefined ? '' : ` · ${agoLabel(nowMs, facts.release.at)}`}
        </span>
      )
    );
  const unread =
    facts.unread === undefined || mode === 'row' ? null : (
      <span className="text-meta text-warn" data-repo-unread="">
        Not read since {facts.unread.since}
      </span>
    );
  const base = `min-w-0 no-underline ${framed ? `${BLOCK} p-panel` : 'px-panel py-xs'}`;
  if (mode === 'row') {
    const status = facts.ci.code === 'not-read' ? undefined : CI_STATUS[facts.ci.code];
    return (
      <RouteLink className={`grid gap-0.5 ${base}`} data-repo-card={label} onNavigate={onNavigate} to={to}>
        <span className="flex min-w-0 items-center gap-xs">
          <span
            className={`shrink-0 ${status === undefined ? 'text-warn' : STATUS_TEXT[status]}`}
            data-repo-ci={facts.ci.code}
          >
            {status === undefined ? null : <StatusIcon status={status} />}
            <span className="sr-only">{facts.ci.word}</span>
          </span>
          <span className="min-w-0 flex-1 truncate text-ui font-semibold text-fg">{label}</span>
          <span className="shrink-0 text-meta text-muted">
            <PrFacts model={model} />
          </span>
        </span>
        <span className="flex min-w-0 pl-[24px]">{commitLine}</span>
      </RouteLink>
    );
  }
  if (mode === 'one')
    return (
      <RouteLink
        className={`grid gap-xs sm:grid-cols-3 ${base}`}
        data-repo-card={label}
        onNavigate={onNavigate}
        to={to}
      >
        <span className="grid min-w-0 gap-0.5">
          {unread}
          {commitLine}
          {who}
        </span>
        <span className="text-meta text-muted">
          <PrFacts model={model} />
        </span>
        <span className="flex min-w-0 text-meta text-muted sm:justify-end">{release}</span>
      </RouteLink>
    );
  return (
    <RouteLink className={`grid gap-0.5 ${base}`} data-repo-card={label} onNavigate={onNavigate} to={to}>
      <span className="flex min-w-0 items-center justify-between gap-xs">
        <span className="min-w-0 truncate text-ui font-semibold text-fg">{label}</span>
        <CiMark model={model} signOnly={false} />
      </span>
      {unread}
      {commitLine}
      {who}
      <span className="flex min-w-0 items-center justify-between gap-sm text-meta text-muted">
        <PrFacts model={model} />
        <span className="flex min-w-0 justify-end">{release}</span>
      </span>
    </RouteLink>
  );
}

/** The project's own repositories with no GitHub facts: a name and where it stands, and the one sentence why there is no more. */
function LocalRepositories({
  daemon,
  project,
  local,
  why,
  refused,
  linkAccount,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly local: readonly { readonly key: string; readonly label: string; readonly path: string }[];
  readonly why: string | undefined;
  /** Repositories GitHub would not give a first read of: each stands here by name with why, in place of "not read yet". */
  readonly refused: readonly WatchedUnread[] | undefined;
  readonly linkAccount: boolean;
  readonly onNavigate: (to: string) => void;
}) {
  const [all, openAll] = useOpenedList(project);
  const shown = all ? local : local.slice(0, LOCAL_SHOWN);
  return (
    <Part
      action={
        local.length > shown.length ? (
          <button className={QUIET} data-overview-all="local" onClick={openAll} type="button">
            All {local.length}
          </button>
        ) : undefined
      }
      id="repositories"
      title="Repositories"
    >
      <RefusedRepos refused={refused} scope="overview" />
      {why !== undefined && (
        <p
          className="m-0 flex flex-wrap items-center gap-x-sm text-meta text-muted"
          data-overview-local-why=""
          role="status"
        >
          <span>{why}</span>
          {linkAccount && (
            <RouteLink
              className={QUIET}
              data-overview-link-account=""
              onNavigate={onNavigate}
              to={`${projectPagePath(daemon, project)}?tab=settings&card=account`}
            >
              {LINK_ACCOUNT_WORDS}
            </RouteLink>
          )}
        </p>
      )}
      <ul className={`m-0 list-none divide-y divide-border-soft p-0 ${BLOCK}`}>
        {shown.map(repo => (
          <li className="grid min-w-0 gap-0.5 px-sm py-xs" data-overview-local={repo.key} key={repo.key}>
            <span className="min-w-0 truncate text-ui font-semibold text-fg">{repo.label}</span>
            <span className="min-w-0 truncate text-meta text-muted">
              {repo.path === '.' ? 'the project folder' : repo.path}
            </span>
          </li>
        ))}
      </ul>
    </Part>
  );
}

/** The most local repositories drawn before "All N". */
const LOCAL_SHOWN = 8;

export function OverviewRepositories({ client, daemon, project, layout, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project, true);
  const now = useNow(nowMs);
  const [expanded, expand] = useOpenedList(project);
  if ('sentence' in read) return <>{read.sentence}</>;
  const models = orderedRepos(read.view.repos);
  const shape = repoShape(models.length, layout, expanded);
  // Nothing read from GitHub yet (no account, watch stopped, first read pending): the project's own repositories still stand here.
  const local = models.length === 0 ? unwatched(read.local, new Set()) : [];
  if (local.length > 0)
    return (
      <LocalRepositories
        daemon={daemon}
        local={local}
        onNavigate={onNavigate}
        project={project}
        why={
          read.view.needsAccount.length > 0 || (!read.view.watch && read.view.watchedBy === 'default')
            ? LOCAL_ONLY_WORDS.noAccount
            : !read.view.watch
              ? LOCAL_ONLY_WORDS.stopped
              : read.view.unreadable === undefined
                ? LOCAL_ONLY_WORDS.notRead
                : undefined
        }
        refused={read.view.unreadable}
        linkAccount={read.view.needsAccount.length > 0 || (!read.view.watch && read.view.watchedBy === 'default')}
      />
    );
  if (shape.form === 'none')
    return read.view.unreadable === undefined ? null : (
      <Part id="repositories" title="Repositories">
        <RefusedRepos refused={read.view.unreadable} scope="overview" />
      </Part>
    );
  const all = models.map(model => model.repo.repo);
  const shown = models.slice(0, shape.shown);
  const first = models[0];
  const one = shape.form === 'one' && first !== undefined;
  const add = (
    <RouteLink
      className={QUIET}
      data-overview-add="repositories"
      onNavigate={onNavigate}
      to={`${projectPagePath(daemon, project)}?tab=settings&card=repositories`}
    >
      Add repositories
    </RouteLink>
  );
  const more =
    shape.hidden > 0 ? (
      <button className={QUIET} data-overview-all="repositories" onClick={expand} type="button">
        All {models.length}
      </button>
    ) : null;
  const entry = (model: RepoCardModel, mode: EntryMode, framed: boolean) => (
    <RepoEntry
      daemon={daemon}
      framed={framed}
      label={repoLabel(model.repo.repo, all)}
      mode={mode}
      model={model}
      nowMs={now}
      onNavigate={onNavigate}
      project={project}
    />
  );
  const key = (model: RepoCardModel) => `${model.repo.repo.owner}/${model.repo.repo.name}`;
  return (
    <Part
      action={
        <span className="flex shrink-0 items-center gap-sm">
          {more}
          {add}
        </span>
      }
      beside={one ? <CiMark model={first} signOnly={false} /> : undefined}
      id="repositories"
      title={one ? repoLabel(first.repo.repo, all) : 'Repositories'}
    >
      {read.stale !== undefined && (
        <p className="m-0 text-meta text-warn" role="status">
          Could not refresh ({read.stale}). These are the last facts that were read.
        </p>
      )}
      {read.view.repos.some(each => each.bytesCut === true) && (
        <p className="m-0 text-meta text-muted" data-overview-cut="" role="status">
          {CUT_BY_BYTES_WORDS}
        </p>
      )}
      {(read.view.waiting !== undefined || read.view.unreadable !== undefined) && (
        <p className="m-0 text-meta text-muted" data-overview-waiting="" role="status">
          {readSoFar(models.length, read.view.waiting ?? 0, read.view.unreadable?.length ?? 0)}
        </p>
      )}
      <RefusedRepos refused={read.view.unreadable} scope="overview" />
      {layout === 'wide' && !one ? (
        <ul className="m-0 grid list-none gap-sm p-0 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map(model => (
            <li className="flex min-w-0 flex-col" key={key(model)}>
              {entry(model, 'card', true)}
            </li>
          ))}
        </ul>
      ) : (
        <ul className={`m-0 list-none divide-y divide-border-soft p-0 ${BLOCK}`}>
          {shown.map(model => (
            <li className="flex min-w-0 flex-col" key={key(model)}>
              {entry(model, one ? 'one' : shape.form === 'rows' ? 'row' : 'card', false)}
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}

function PullLine({
  daemon,
  project,
  repo,
  label,
  pull,
  nowMs,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly repo: WatchedRepo['repo'];
  /** The repository's name, or none when the project has only one (it is in the heading). */
  readonly label: string | undefined;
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
        className="flex min-h-[44px] min-w-0 flex-1 items-start gap-xs px-panel py-xs no-underline"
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
            {label === undefined ? '' : `${label} · `}#{pull.number} · <bdi>{pull.author.login}</bdi> ·{' '}
            {agoLabel(nowMs, pull.updatedAt)}
          </span>
        </span>
        {word !== undefined && <span className={`shrink-0 text-meta ${TONE[pullWordTone(word)]}`}>{word}</span>}
      </RouteLink>
    </li>
  );
}

export function OverviewOpenPulls({ client, daemon, project, layout, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project, false);
  const now = useNow(nowMs);
  if ('sentence' in read) return <>{read.sentence}</>;
  // Nothing was read from GitHub (no account, watch stopped, first read pending): "No open PRs" would be untrue. The Repositories part
  // above already says why when it lists the project's own repositories; with none, the part says the reason itself.
  if (read.view.repos.length === 0) {
    if (read.local.length > 0) return null;
    const reason = emptyReason(read.view, [], 'all', read.noRepo);
    return reason === undefined ? null : (
      <Part id="open-prs" title="Open PRs">
        <p className="m-0 text-meta text-muted" data-overview-open-prs-empty={reason} role="status">
          {EMPTY_WORDS[reason]}
        </p>
      </Part>
    );
  }
  const all = openPullsOf(read.view);
  // A repository GitHub would not let be read is not one with nothing open: the empty line says it is about the ones that were read.
  const refusedAny =
    (read.view.unreadable?.length ?? 0) > 0 || read.view.repos.some(repo => repo.problem !== undefined);
  const names = read.view.repos.map(repo => repo.repo);
  const single = read.view.repos.length === 1;
  const shown = all.slice(0, pullsShown(layout));
  return (
    <Part
      action={
        all.length > shown.length ? (
          <RouteLink
            className={QUIET}
            data-overview-all="open-prs"
            onNavigate={onNavigate}
            to={`${projectPagePath(daemon, project)}?tab=prs`}
          >
            All {totalWord(openTotal(read.view.repos))}
          </RouteLink>
        ) : undefined
      }
      id="open-prs"
      title="Open PRs"
    >
      {all.length === 0 ? (
        <p className="m-0 text-meta text-muted" data-overview-open-prs-empty={refusedAny ? 'read' : 'none'}>
          {refusedAny ? 'No open PRs in the repositories that could be read.' : 'No open PRs.'}
        </p>
      ) : (
        <ul className={`m-0 list-none divide-y divide-border-soft p-0 ${BLOCK}`}>
          {shown.map(({ repo, pull }) => (
            <PullLine
              daemon={daemon}
              key={`${repo.owner}/${repo.name}#${pull.number}`}
              label={single ? undefined : repoLabel(repo, names)}
              nowMs={now}
              onNavigate={onNavigate}
              project={project}
              pull={pull}
              repo={repo}
            />
          ))}
        </ul>
      )}
    </Part>
  );
}

export function OverviewLatest({ client, daemon, project, onNavigate, nowMs }: OverviewPartProps) {
  const read = useProjectView(client, project, false);
  const now = useNow(nowMs);
  if ('sentence' in read) return <>{read.sentence}</>;
  const items = latestOf(read.view.repos);
  if (items.length === 0) return null;
  const names = read.view.repos.map(repo => repo.repo);
  const single = read.view.repos.length === 1;
  return (
    <Part id="latest" title="Latest">
      <ul className={`m-0 list-none divide-y divide-border-soft p-0 ${BLOCK}`}>
        {items.map(item => (
          <li className="min-w-0" key={`${item.kind}|${item.repo.owner}/${item.repo.name}|${item.at}|${item.text}`}>
            <RouteLink
              className="flex min-w-0 items-start gap-xs px-panel py-xs no-underline"
              onNavigate={onNavigate}
              to={`${projectPagePath(daemon, project)}?tab=${item.kind === 'release' ? 'releases' : 'ci'}`}
            >
              <span className="mt-0.5 shrink-0 text-muted" data-latest-kind={item.kind}>
                {item.kind === 'release' ? (
                  <Tag aria-hidden="true" size={16} />
                ) : (
                  <GitCommitHorizontal aria-hidden="true" size={16} />
                )}
                <span className="sr-only">{item.kind === 'release' ? 'Release' : 'Commit'}</span>
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="min-w-0 text-ui text-fg [overflow-wrap:anywhere]">
                  <bdi>{item.text}</bdi>
                </span>
                <span className="min-w-0 text-meta text-muted">
                  {single ? '' : `${repoLabel(item.repo, names)} · `}
                  {item.by === undefined ? '' : `${item.by} · `}
                  {agoLabel(now, item.at)}
                </span>
              </span>
            </RouteLink>
          </li>
        ))}
      </ul>
    </Part>
  );
}
