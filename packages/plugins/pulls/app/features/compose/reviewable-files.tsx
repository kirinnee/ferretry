import { useCallback, useMemo } from 'react';
import { findLine, type LineExtras, type ParsedPatch, parsePatch } from '@ferretry/app/ui';
import type { PullDetail, PullFile } from '../../../contract/index.ts';
import { PullFilesView, type Reach } from '../diff/index.ts';
import { usePullFiles } from '../diff/use-pull-files.ts';
import { OutdatedThreads, placeThreads, ThreadCard, threadsAt, useThreads } from '../threads/index.ts';
import type { DiffRows } from '../threads/index.ts';
import type { PullAddress, PullsClient } from '../../lib/client.ts';
import { wordsPressed } from '../../lib/quoted-words.ts';
import type { ThingPlace } from '../../lib/thing.ts';
import { commentName } from '../pr-page/place.ts';
import { useMaybeCompose } from './context.tsx';
import { DiffSelectionScope, ThreadSelectionScope } from './scopes.tsx';
import { ReplyBox } from './reply-box.tsx';
import { ResolveButton } from './resolve-button.tsx';

/** Which rows the files' hunks draw: asked of the parser E5 owns, one file's patch read once and only when asked. */
function rowsOf(files: readonly PullFile[]): DiffRows {
  const patches = new Map(files.map(file => [file.path, file.patch] as const));
  const parsed = new Map<string, ParsedPatch | undefined>();
  return {
    hasLine(path, side, line) {
      if (!parsed.has(path)) {
        const patch = patches.get(path);
        parsed.set(path, patch === undefined ? undefined : parsePatch(patch));
      }
      const hunks = parsed.get(path);
      return hunks !== undefined && findLine(hunks, side, line) !== undefined;
    },
  };
}

/**
 * The Files tab with its review threads and its ways to write: the diff (E5), the threads drawn under their lines (E6) with
 * a **Reply** under each, and a selection of diff lines that offers **Quote** and **Comment on these lines** (E7). The
 * threads are placed only once the files are known, so a thread is drawn once, where it belongs, and never moves.
 */
export function ReviewableFiles({
  client,
  daemon,
  address,
  pull,
  at,
  refresh = 0,
}: {
  /** The comment or the lines a link led to: their file is opened as far as them. */
  readonly at?: ThingPlace | undefined;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly pull: PullDetail;
  /** Moves when the page saw this PR change: the files and the threads are read again. */
  readonly refresh?: number;
}) {
  // A second, conditional read of the same files (a `304` for the daemon): the thread placement needs the hunks' rows.
  const files = usePullFiles(client, address.project, address, address.number, refresh).state;
  const compose = useMaybeCompose();
  const reload = compose?.threadsReload;
  const reloadThreads = compose?.reloadThreads;
  const threads = useThreads(client, {
    ...address,
    updatedAt: pull.updatedAt,
    reload: (reload ?? 0) + refresh,
  });
  const placement = useMemo(() => {
    if (files.status !== 'ready') return undefined;
    const known =
      threads.status === 'ready' ? threads.answer : threads.status === 'failed' ? threads.answer : undefined;
    return known === undefined ? undefined : placeThreads(known.threads, rowsOf(files.answer.files));
  }, [files, threads]);

  // Named lines are known at once: the threads that come in later must not open again what the reader has folded meanwhile.
  const named = useMemo(
    (): Reach | undefined =>
      at === undefined || 'comment' in at
        ? undefined
        : {
            path: at.path,
            side: at.side ?? 'right',
            from: at.line,
            line: at.endLine ?? at.line,
            words: wordsPressed({ owner: address.owner, name: address.name, number: address.number, at }),
          },
    [at, address.owner, address.name, address.number],
  );
  const commented = useMemo((): Reach | undefined => {
    if (at === undefined || !('comment' in at)) return undefined;
    for (const threadsOfLine of placement?.onLine.values() ?? [])
      for (const thread of threadsOfLine)
        if (thread.comments.some(comment => commentName(comment.url) === at.comment))
          return { path: thread.path, side: thread.side, line: thread.line };
    return undefined;
  }, [at, placement]);
  const reach = named ?? commented;

  const lineExtras = useCallback<LineExtras>(
    at => {
      const here = placement === undefined ? [] : threadsAt(placement, at.path, at.side, at.line);
      if (here.length === 0) return null;
      return (
        <div
          className="grid gap-sm px-sm py-xs font-ui"
          data-compose-extras=""
          data-line-threads={`${at.path}:${at.side}:${String(at.line)}`}
        >
          {here.map(thread => (
            <div className="grid gap-xs" key={thread.id}>
              <ThreadCard thread={thread} />
              <ReplyBox thread={thread} />
            </div>
          ))}
        </div>
      );
    },
    [placement],
  );

  return (
    <div className="grid min-w-0 gap-sm">
      {threads.status === 'failed' && (
        <div className="grid gap-xs text-meta text-warn" data-threads-failed="" role="status">
          <p className="m-0 flex flex-wrap items-center gap-xs">
            Review comments could not be read.
            {reloadThreads === undefined ? null : (
              <button className="kt-btn kt-btn--sm" onClick={reloadThreads} type="button">
                Try again
              </button>
            )}
          </p>
          <details>
            <summary className="cursor-pointer text-muted">Details</summary>
            <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words text-muted">
              {threads.message}
            </pre>
          </details>
        </div>
      )}
      <DiffSelectionScope>
        <PullFilesView
          client={client}
          daemon={daemon}
          lineExtras={lineExtras}
          number={address.number}
          project={address.project}
          reach={reach}
          refresh={refresh}
          repo={{ provider: 'github', owner: address.owner, name: address.name }}
        />
      </DiffSelectionScope>
      {placement !== undefined && (
        <div data-compose-extras="">
          <ThreadSelectionScope>
            <OutdatedThreads
              actions={thread => (
                <div className="flex flex-wrap items-center gap-xs px-sm pb-xs">
                  <ResolveButton thread={thread} />
                </div>
              )}
              placement={placement}
            />
          </ThreadSelectionScope>
        </div>
      )}
    </div>
  );
}
