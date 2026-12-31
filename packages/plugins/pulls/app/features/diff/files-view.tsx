import { isPicturePath } from '@ferretry/std';
import {
  Button,
  DiffViewBar,
  type LineExtras,
  Loading,
  useDiffView,
  useSplitRoom,
  VisibleRuns,
} from '@ferretry/app/ui';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { type ContentSide, isMarkdownPath, type PullFile, type RepoRef } from '../../../contract/index.ts';
import { DiffFile, type Reach } from './diff-file.tsx';
import { FileTree } from './file-tree.tsx';
import { type PullsClient, pullParams, pullsApi } from '../../lib/client.ts';
import { readOnce } from './read-once.ts';
import { usePullFiles } from './use-pull-files.ts';
import { useViewedTicks } from './use-viewed.ts';
import { useWide } from './use-wide.ts';

/** How many file cards a PR draws at first, and at each "Show more files": 3,000 files never mean 3,000 cards at once. */
export const FILES_PER_PAGE = 25;

/** A card's element id: its place in the list, so two paths that look alike (`a b`, `a_b`) never share one. */

const anchorOf = (index: number): string => `pulls-file-${index}`;

export interface PullFilesViewProps {
  readonly client: PullsClient;
  /** The project's id (a daemon-local uuid). */
  readonly project: string;
  readonly repo: RepoRef;
  readonly number: number;
  /** Tells the viewed ticks apart per machine; two daemons can hold the same project id. */
  readonly daemon?: string;
  /** Draws review threads under a line (E6). Absent: the diff has none. */
  readonly lineExtras?: LineExtras;
  /** Moves when the page saw the PR change: the files are read again (a `304` while nothing moved). */
  readonly refresh?: number;
  /** A line somebody is on their way to: its file is drawn, open, as far as that line. */
  readonly reach?: Reach | undefined;
}

/**
 * The Files tab of a pull request: a filterable tree of the changed files (beside them from 1024 px) and their diffs, read the way this
 * device reads every diff, in two halves only where the cards have the width for it. The PR page (E4) mounts it; nothing here knows the page it sits in.
 */
export function PullFilesView({
  client,
  project,
  repo,
  number,
  daemon = 'this-daemon',
  lineExtras,
  refresh = 0,
  reach,
}: PullFilesViewProps) {
  const { state, reload } = usePullFiles(client, project, repo, number, refresh);
  const wide = useWide();
  const { split: wanted, drawn: rendered } = useDiffView();
  const { box, room } = useSplitRoom(wide);
  const files = state.status === 'ready' ? state.answer.files : [];
  const ticks = useViewedTicks(`${daemon}.${project}.${repo.owner}.${repo.name}.${number}`);
  const [limit, setLimit] = useState(FILES_PER_PAGE);
  // A file picked in the tree that is still folded is drawn where it belongs in the list, with the files between left
  // folded; it is scrolled to once it is on the page. Picking the last of 3,000 files draws one card, not 3,000.
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [target, setTarget] = useState<number | undefined>(undefined);
  const drawn = (index: number): boolean =>
    index < limit || picked.has(index) || (reach !== undefined && files[index]?.path === reach.path);
  useEffect(() => {
    if (target === undefined || !(target < limit || picked.has(target))) return;
    const card = document.getElementById(anchorOf(target));
    card?.scrollIntoView({ block: 'start' });
    card?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    setTarget(undefined);
  }, [target, limit, picked]);
  const pick = (path: string): void => {
    const index = files.findIndex(file => file.path === path);
    if (index === -1) return;
    setPicked(value => (value.has(index) ? value : new Set(value).add(index)));
    setTarget(index);
  };
  const total = useMemo(
    () =>
      files.reduce((sum, file) => ({ add: sum.add + file.additions, del: sum.del + file.deletions }), {
        add: 0,
        del: 0,
      }),
    [files],
  );
  const [treeOpen, setTreeOpen] = useState(false);
  const drawable = useMemo(() => files.some(file => isMarkdownPath(file.path) || isPicturePath(file.path)), [files]);
  // Rendered Markdown stands in Durian's viewer, which has controls of its own: with nothing else in the list, ours over the lines would do nothing.
  const lines = useMemo(() => !rendered || files.some(file => !isMarkdownPath(file.path)), [files, rendered]);
  // A file that can be drawn, at the PR's base or head commit, through the daemon (the account's token never reaches the app).
  // It changes with `refresh`, so a rendered file follows a push the way the diff does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` is the trigger; the callback does not read it
  const contentOf = useMemo(
    () =>
      readOnce(
        async (side: ContentSide, path: string) =>
          await pullsApi(client).content({
            params: pullParams({ project, owner: repo.owner, name: repo.name, number }),
            query: { side, path },
          }),
      ),
    [client, project, repo.owner, repo.name, number, refresh],
  );

  if (state.status === 'loading') return <Loading kind="page" label="Loading the changed files…" />;
  if (state.status === 'failed')
    return (
      <div className="grid justify-items-start gap-sm" data-pulls-files="failed" role="alert">
        <p className="m-0 text-cell text-err">{state.message}</p>
        <Button onClick={reload} size="sm">
          Try again
        </Button>
      </div>
    );
  if (files.length === 0)
    return (
      <p className="m-0 text-cell text-muted" data-pulls-files="empty">
        This pull request changes no files.
      </p>
    );

  const split = room && wanted;
  const viewed = (file: PullFile): boolean => ticks.isViewed(file);
  // The cards in list order; each run of folded files between them is one line, and the first run has the button.
  const cards: ReactNode[] = [];
  let folded = 0;
  const closeRun = (at: number): void => {
    if (folded === 0) return;
    cards.push(
      <p
        className="m-0 flex flex-wrap items-center gap-sm text-meta text-muted"
        data-files-more={folded}
        key={`more-${at}`}
      >
        {folded} more files, listed in the tree.
        {at - folded === limit ? (
          <Button onClick={() => setLimit(value => value + FILES_PER_PAGE)} size="sm">
            Show {Math.min(FILES_PER_PAGE, files.length - limit)} more files
          </Button>
        ) : null}
      </p>,
    );
    folded = 0;
  };
  files.forEach((file, index) => {
    if (!drawn(index)) {
      folded += 1;
      return;
    }
    closeRun(index);
    cards.push(
      <DiffFile
        anchor={anchorOf(index)}
        contentOf={contentOf}
        extras={lineExtras}
        file={file}
        key={file.path}
        onViewed={value => ticks.setViewed(file, value)}
        reach={reach?.path === file.path ? reach : undefined}
        split={split}
        viewed={viewed(file)}
      />,
    );
  });
  closeRun(files.length);
  return (
    <div className="grid min-w-0 gap-sm" data-pulls-files="ready">
      <div className="flex flex-wrap items-center gap-sm text-meta text-muted">
        <span>
          {files.length} files changed <span className="text-ok">+{total.add}</span>{' '}
          <span className="text-err">−{total.del}</span>
        </span>
        <span aria-live="polite">
          {files.filter(viewed).length} of {files.length} viewed
        </span>
        <DiffViewBar drawable={drawable} lines={lines} room={room} />
        <span className="flex items-center gap-xs">
          {wide ? null : (
            <Button aria-expanded={treeOpen} onClick={() => setTreeOpen(value => !value)} size="sm">
              {treeOpen ? 'Hide file list' : 'File list'}
            </Button>
          )}
          <Button onClick={reload} size="sm">
            Refresh
          </Button>
        </span>
      </div>
      {reach === undefined || files.some(file => file.path === reach.path) ? null : (
        <p className="m-0 text-meta text-warn [overflow-wrap:anywhere]" data-diff-gone={reach.path} role="status">
          <VisibleRuns text={reach.path} /> is not one of the files this pull request changes now.
        </p>
      )}
      {state.answer.truncated ? (
        <p className="m-0 text-meta text-warn" role="status">
          GitHub lists at most 3000 files, so some are not shown here.
        </p>
      ) : null}
      {state.answer.unreadable > 0 ? (
        <p className="m-0 text-meta text-warn" role="status">
          {state.answer.unreadable} files could not be read and are left out.
        </p>
      ) : null}
      <div className={wide ? 'grid min-w-0 grid-cols-[18rem_minmax(0,1fr)] items-start gap-md' : 'grid min-w-0 gap-sm'}>
        {wide || treeOpen ? (
          <div className={wide ? 'sticky top-0 self-start' : ''}>
            <FileTree
              files={files}
              onPick={path => {
                pick(path);
                setTreeOpen(false);
              }}
              viewed={viewed}
            />
          </div>
        ) : null}
        <div className="grid min-w-0 gap-sm" ref={box}>
          {cards}
        </div>
      </div>
    </div>
  );
}
