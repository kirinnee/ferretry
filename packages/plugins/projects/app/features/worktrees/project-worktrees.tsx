/**
 * THE PROJECT'S BRANCHES AND WORKTREES (F-120, F-121): one panel listing, for every repository the project holds, each
 * worktree Git names with its branch and what Git says about it right now, and for a checkout Ferretry has no record of
 * (an old, hand-made one) the offer to adopt it.
 *
 * Projects owns none of the facts: the rows are Ferrets' own repository list, read once per repository. A repository whose
 * list could not be read says so beside its name; it is never drawn as "no worktrees". Adopting keeps the checkout where
 * it is (Ferrets never moves one), so the offer is the one existing in-place act and the list is read again after it.
 */
import { Spinner } from '@ferretry/app/ui';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FerretsChanged, type RepoWorktreeListResponse, type RepoWorktreeRow } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { reasonOf } from '../../lib/client.ts';
import { adoptWorktree, readRepoWorktrees, type WorktreeSource, worktreeSources } from './worktrees-api.ts';
import { WorktreeMove } from './worktree-move.tsx';
import { ferretTouch } from './ferret-touch.ts';
import { useNearScreen } from './near-screen.ts';

type Reading =
  | { readonly kind: 'unread' }
  | { readonly kind: 'failed'; readonly reason: string }
  /** A linked checkout of another repository, which lists it: nothing failed. */
  | { readonly kind: 'linked' }
  | { readonly kind: 'ready'; readonly list: RepoWorktreeListResponse };

/** The last list of each repository, per daemon, for as long as the app is open: coming back to a project draws it at once. */
const KEPT = new WeakMap<ProjectsClient, Map<string, RepoWorktreeListResponse>>();
const keptLists = (client: ProjectsClient): Map<string, RepoWorktreeListResponse> => {
  const known = KEPT.get(client);
  if (known !== undefined) return known;
  const made = new Map<string, RepoWorktreeListResponse>();
  KEPT.set(client, made);
  return made;
};

/** A checkout Git lists that Ferretry holds no record of: the main checkout and a bare repository are never offered. */
export const isStray = (row: RepoWorktreeRow): boolean => row.tracked === 'none' && !row.main && !row.bare;

/**
 * Why a stray checkout cannot be adopted, when the daemon would refuse it: a detached HEAD has no branch to keep a record
 * against, and a folder Git says is gone has nothing there to adopt. `undefined` is an offer the daemon will take.
 */
export const cannotAdopt = (row: RepoWorktreeRow): string | undefined => {
  if (row.live.prunable !== undefined)
    return 'Its folder is missing on disk, so there is nothing to adopt. Run "git worktree prune" in the repository to forget it.';
  if (row.live.detached)
    return 'It is on a detached HEAD, which Ferretry cannot adopt. Check out a branch in it first, then adopt it.';
  return undefined;
};

/** How each live ferret is named, in `fy ps`'s words; one that is not proven working, starting or idle is only present. */
const ACTIVITY_WORDS = [
  ['working', 'working'],
  ['starting', 'starting'],
  ['idle', 'idle'],
  ['unknown', 'present'],
] as const;

/** The words for what Git says about one checkout; an undetermined fact is not guessed. */
const facts = (row: RepoWorktreeRow): readonly string[] => {
  const { live } = row;
  const status = live.status;
  const dirty =
    status !== undefined &&
    (status.staged || status.unstaged || status.untracked || status.conflicted || status.dirtySubmodule);
  const out: string[] = [];
  if (status === undefined) out.push('state unknown');
  else out.push(dirty ? 'uncommitted changes' : 'clean');
  if (live.ahead !== undefined && live.ahead > 0) out.push(`${live.ahead} ahead`);
  if (live.behind !== undefined && live.behind > 0) out.push(`${live.behind} behind`);
  if (live.integrated === true) out.push('merged');
  if (live.locked !== undefined) out.push('locked');
  if (live.prunable !== undefined) out.push('missing on disk');
  const present = (row.ferrets ?? []).filter(ferret => ferret.active);
  for (const [activity, word] of ACTIVITY_WORDS) {
    const count = present.filter(ferret => ferret.activity === activity).length;
    if (count > 0) out.push(`${count} ferret${count === 1 ? '' : 's'} ${word}`);
  }
  return out;
};

const TRACKED = { managed: 'Ferretry made it', adopted: 'adopted', none: 'not tracked' } as const;

function Row({
  row,
  busy,
  onAdopt,
  client,
  project,
  source,
  onMoved,
}: {
  readonly row: RepoWorktreeRow;
  readonly busy: boolean;
  readonly onAdopt: (path: string) => void;
  readonly client: ProjectsClient;
  readonly project: string;
  readonly source: WorktreeSource;
  readonly onMoved: () => Promise<void>;
}) {
  const stray = isStray(row);
  const blocked = stray ? cannotAdopt(row) : undefined;
  return (
    <li
      className="grid min-w-0 gap-1 rounded-panel border border-border-strong bg-surface-2 px-panel py-2"
      data-project-worktree={row.path}
      data-project-worktree-tracked={row.tracked}
    >
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-sm gap-y-0.5">
        <span className="mono min-w-0 break-all text-ui font-medium text-fg">
          {row.live.branch ?? (row.live.detached ? 'detached HEAD' : 'no branch')}
        </span>
        <span className="text-2xs text-muted">{row.main ? 'main checkout' : TRACKED[row.tracked]}</span>
      </span>
      <span className="mono break-all text-2xs text-muted">{row.path}</span>
      {!row.bare && <span className="text-meta text-muted">{facts(row).join(' · ')}</span>}
      {blocked !== undefined && (
        <span className="text-meta leading-base text-muted" data-project-worktree-no-adopt={row.path}>
          {blocked}
        </span>
      )}
      {stray && blocked === undefined && (
        <span className="grid justify-items-start gap-1" data-project-worktree-offer={row.path}>
          <span className="text-meta leading-base text-muted">
            Ferretry has no record of this old checkout. Adopting it keeps it exactly where it is, so Ferretry can list,
            protect and tidy it.
          </span>
          <button
            className="kt-btn kt-btn--sm"
            type="button"
            data-project-worktree-adopt={row.path}
            disabled={busy}
            onClick={() => onAdopt(row.path)}
          >
            {busy ? <Spinner /> : null}
            {busy ? 'Adopting…' : 'Adopt in place'}
          </button>
        </span>
      )}
      <WorktreeMove row={row} client={client} project={project} source={source} onMoved={onMoved} />
    </li>
  );
}

const RepoGroup = memo(function RepoGroup({
  client,
  source: given,
  project,
  listedElsewhere,
  onListed,
  start,
}: {
  readonly client: ProjectsClient;
  readonly source: WorktreeSource;
  readonly project: string;
  /** Another repository group of this project lists this one's folder as its own checkout. */
  readonly listedElsewhere: boolean;
  readonly onListed: (commonDir: string, paths: readonly string[]) => void;
  /** False until the reads the person sees first (the ferret list) have answered: the herd of worktree reads starts after them. */
  readonly start: boolean;
}) {
  const { name, folder, commonDir, project: own } = given;
  // Each change of the project's record makes every source anew. The same repository keeps its read, and its turn in the line.
  const source = useMemo<WorktreeSource>(
    () => ({ name, folder, commonDir, ...(own === undefined ? {} : { project: own }) }),
    [name, folder, commonDir, own],
  );
  const memory = keptLists(client);
  const place = `${project}\n${commonDir}`;
  // The last list of this repository, when the page was open before: drawn at once, and read again behind it.
  const [reading, setReading] = useState<Reading>(() => {
    const list = memory.get(place);
    return list === undefined ? { kind: 'unread' } : { kind: 'ready', list };
  });
  const [adopting, setAdopting] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [near, watched] = useNearScreen();
  const [touch] = useState(ferretTouch);
  /** Something may have changed since the last read was sent (or none was): read when the repository is near the screen. */
  const due = useRef(true);
  /** Reads now if the repository is near the screen and something is due; there is none while nothing may be read. */
  const look = useRef<(() => void) | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Every read takes a ticket when it is sent. Replies can arrive in any order (the daemon snapshots who is working before
  // its async Git inspection), so a reply older than the newest one already shown is dropped, never drawn over it.
  const issued = useRef(0);
  const shown = useRef(0);
  const read = useCallback(
    (signal?: AbortSignal) => {
      const ticket = ++issued.current;
      const asked = touch.asked();
      due.current = false;
      const current = (): boolean => mounted.current && ticket > shown.current;
      return readRepoWorktrees(client, source, project, false, signal).then(
        list => {
          if (!current()) return;
          shown.current = ticket;
          touch.settle(asked, list);
          memory.set(place, list);
          setReading({ kind: 'ready', list });
        },
        (cause: unknown) => {
          due.current = true;
          // Taken out of the line: it says nothing about the repository. When it is still looked at, its read takes a new turn.
          if (signal?.aborted === true && cause === signal.reason) {
            look.current?.();
            return;
          }
          if (!current()) return;
          // Rows read since the page opened stay when a later read fails. Rows kept from before stand for nothing once the first read
          // fails (the folder may be gone): the reason is shown instead, and they are not kept any longer.
          if (shown.current > 0) return;
          memory.delete(place);
          setReading(
            (cause as { code?: unknown } | null)?.code === 'linked_checkout'
              ? { kind: 'linked' }
              : { kind: 'failed', reason: reasonOf(cause) },
          );
        },
      );
    },
    [client, source, project, touch, memory, place],
  );
  useEffect(() => {
    if (reading.kind === 'ready')
      onListed(
        commonDir,
        reading.list.worktrees.map(row => row.path),
      );
  }, [reading, commonDir, onListed]);
  useEffect(() => {
    if (!start) return undefined;
    const left = new AbortController();
    const ask = (): void => {
      if (near && due.current) void read(left.signal);
    };
    look.current = ask;
    ask();
    // A ferret's turn starting or ending changes who is working here: read again, one read at a time.
    let reading = false;
    let again = false;
    const refresh = (): void => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      void read(left.signal).then(() => {
        reading = false;
        if (again && !left.signal.aborted) {
          again = false;
          refresh();
        }
      });
    };
    const stop = client.subscribe?.(FerretsChanged, change => {
      if (!touch.touches(change)) return;
      due.current = true;
      if (near) refresh();
    });
    return () => {
      // A change that was still to be read stays due for the next time this repository is near the screen.
      if (again) due.current = true;
      look.current = undefined;
      left.abort();
      stop?.();
    };
  }, [client, read, start, near, touch]);

  const adopt = (path: string): void => {
    setAdopting(path);
    setRefused(null);
    adoptWorktree(client, path).then(
      () => read().then(() => setAdopting(null)),
      (cause: unknown) => {
        setRefused(reasonOf(cause));
        setAdopting(null);
      },
    );
  };

  // A repository found inside the folder that is itself a linked checkout of one listed above has no common directory of its own
  // to ask about (Ferrets refuses its `.git` file): it is already shown there, so it is not a second, failed repository.
  if ((reading.kind === 'failed' || reading.kind === 'linked') && listedElsewhere) return null;
  return (
    <div
      ref={watched}
      className="grid gap-xs"
      data-project-worktree-repo={name}
      data-project-worktree-state={reading.kind}
    >
      <h3 className="m-0 mono break-all text-ui font-semibold text-fg">{name}</h3>
      {reading.kind === 'unread' && <p className="m-0 text-meta text-muted">Reading this repository’s worktrees…</p>}
      {reading.kind === 'linked' && (
        <p className="m-0 text-meta text-muted">A linked checkout. Its own repository lists it.</p>
      )}
      {reading.kind === 'failed' && (
        <p className="m-0 text-meta text-warn" role="status">
          Could not read this repository’s worktrees: {reading.reason}
        </p>
      )}
      {reading.kind === 'ready' && (
        <>
          <ul className="m-0 grid list-none gap-xs p-0">
            {reading.list.worktrees.map(row => (
              <Row
                key={row.path}
                row={row}
                busy={adopting === row.path}
                onAdopt={adopt}
                client={client}
                project={project}
                source={source}
                onMoved={() => read()}
              />
            ))}
          </ul>
          {reading.list.truncated && (
            <p className="m-0 text-meta text-warn">
              Git lists {reading.list.total} worktrees; only the first {reading.list.worktrees.length} are shown.
            </p>
          )}
        </>
      )}
      {refused !== null && (
        <p className="m-0 text-meta text-err" role="alert" data-project-worktree-refused="">
          This daemon refused it: {refused}
        </p>
      )}
    </div>
  );
});

/** How long the worktree reads wait for the ferret list at most: a list that never answers (a computer that is away) does not hold them for ever. */
const WORKTREE_HOLD_MS = 4000;

export function ProjectWorktrees({
  client,
  project,
  start: answered = true,
  holdMs = WORKTREE_HOLD_MS,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  readonly holdMs?: number;
  /** The Ferrets tab holds the reads back until its own list has answered, so 50 lists never stand in front of it. */
  readonly start?: boolean;
}) {
  const sources = useMemo(() => worktreeSources(project), [project]);
  // The ferret list answered (or failed): go. Else go anyway after the hold.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (answered) return undefined;
    const timer = setTimeout(() => setWaited(true), holdMs);
    return () => clearTimeout(timer);
  }, [answered, holdMs]);
  const start = answered || waited;
  const [listed, setListed] = useState<Readonly<Record<string, readonly string[]>>>({});
  const onListed = useCallback((commonDir: string, paths: readonly string[]) => {
    setListed(previous => {
      const before = previous[commonDir];
      return before?.length === paths.length && before.every((path, at) => path === paths[at])
        ? previous
        : { ...previous, [commonDir]: paths };
    });
  }, []);
  /** Each listed checkout, and the repositories that list it. */
  const listers = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const [commonDir, paths] of Object.entries(listed))
      for (const path of paths) by.set(path, [...(by.get(path) ?? []), commonDir]);
    return by;
  }, [listed]);
  if (sources.length === 0)
    return (
      <p className="m-0 text-meta text-faint" data-project-worktrees="none">
        No repository has been found in this project’s folder yet, so there are no branches to list.
      </p>
    );
  return (
    <div className="grid gap-panel" data-project-worktrees="some">
      {sources.map(source => (
        <RepoGroup
          key={source.commonDir}
          client={client}
          source={source}
          project={project.id}
          listedElsewhere={(listers.get(source.folder) ?? []).some(commonDir => commonDir !== source.commonDir)}
          onListed={onListed}
          start={start}
        />
      ))}
    </div>
  );
}
