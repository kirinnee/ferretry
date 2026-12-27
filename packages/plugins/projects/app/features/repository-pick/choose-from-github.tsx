/**
 * "CHOOSE FROM GITHUB" under a project's repositories (More > Repositories) and on the empty project's question: the repository
 * picker, opened in place, and the copy it starts.
 *
 * THE PRESS SENDS WHAT WAS SHOWN. The picker draws the placement question's answer for each account that has ticks; the press hands
 * exactly those over (`groups`) and the copy sends them, so a name that changed in between answers 409 (`placement_changed`) with the
 * new placement instead of being copied under a name nobody saw. After a 409 the rows of that account say where each will lie now,
 * and Try again presses ALL of that account's rows with the new placement (one press for the group, never one row against a
 * placement made for several).
 *
 * Then the page asks the daemon for the project's jobs until none waits or runs. A failed ASK is not a failed copy: the rows stay
 * as they were, one quiet line says so, and the page asks again after a longer pause. The jobs live in the daemon; a page that
 * comes back finds them again (`resume`), the newest job of each repository counts, and the daemon's own words about a half copy are shown.
 */
import { useAppHook } from '@ferretry/app';
import { useEffect, useRef, useState } from 'react';
import {
  isProjectsConnectAccount,
  type ProjectInfo,
  ProjectInfoSchema,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
} from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { useGitAccounts } from '../create-project/use-git-accounts.ts';
import type { CopyRow } from './copies-model.ts';
import {
  cancelCopy,
  changedPlacement,
  type CopyAnswer,
  type CopyJob,
  latestPerRepository,
  pressCopy,
  readCopyState,
  rowStateOf,
} from './copy-api.ts';
import { askPlacement, type Placed } from './placement-api.ts';
import { RepositoryCopies } from './repository-copies.tsx';
import { type PickedRepository, type PressGroup, RepositoryPicker } from './repository-picker.tsx';
import { halfCopiedWords, type UnfinishedCopies } from './use-unfinished-copies.ts';

/** The paths of the repositories the project holds now (the project is read again; any failure = none known). */
const repositoriesOfProject = async (
  client: ProjectsClient,
  projectId: string,
): Promise<readonly { path: string; remote?: string }[] | undefined> => {
  try {
    const projects = ProjectInfoSchema.array().parse(await client.call('GET /v1/projects'));
    return (projects.find(one => one.id === projectId)?.repos ?? []).map(repo => ({
      path: repo.path,
      remote: repo.remote,
    }));
  } catch {
    // A failed ask is not a no: nothing is said about the row.
    return undefined;
  }
};

/** Whether the project holds this repository: its remote names owner/name (a straight copy lies in "."), or its folder is the copy's folder. */
const holdsRepository = (
  held: readonly { path: string; remote?: string }[],
  row: { owner: string; name: string },
  folder: string | undefined,
): boolean => {
  const slug = (row.owner === '' ? row.name : `${row.owner}/${row.name}`).toLowerCase();
  return held.some(
    repo =>
      repo.remote?.toLowerCase().endsWith(`/${slug}`) === true ||
      (folder !== undefined && (folder === repo.path || folder.endsWith(`/${repo.path}`))),
  );
};

const NO_PROJECT_FACTS = { here: new Set<number>(), takenFolders: new Set<string>() } as const;
/** How often the page asks the daemon for the jobs while one waits or runs, and how long it waits after an ask that failed. */
const POLL_MS = 1500;
const LOST_MS = 5000;
const STILL_GOING = new Set(['next', 'copying']);
/** A row that is not going well: the daemon's words about the whole (still linked, cut short, a part left) are shown with it. */
const problemRow = (kind: string): boolean => kind !== 'here' && kind !== 'next' && kind !== 'copying';

interface Shown {
  readonly login: string;
  readonly rows: readonly CopyRow[];
  /** The daemon's own words of the last answer (a half copy it found, "still linked", ...). */
  readonly words: string;
}

export function ChooseFromGithub({
  client,
  daemon,
  project,
  onCloned,
  initiallyOpen = false,
  resume,
  onWorking,
  onPasteLink,
  wait = ms => new Promise<void>(resolve => setTimeout(resolve, ms)),
}: {
  readonly client: ProjectsClient;
  /** The daemon this page is on (it provides the way to connect an account). */
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** A copy stands: the page reads the registry again. */
  readonly onCloned: () => void;
  /** The list stands open from the start (the empty project's question). */
  readonly initiallyOpen?: boolean;
  /** Copies the daemon still holds for this project (found on load): their rows stand again, and the ones still going are followed. */
  readonly resume?: UnfinishedCopies | null;
  /** True while any row is not yet here: the caller keeps the place of the rows on screen. */
  /** `anyHere`: at least one of the copies ended here (a press whose copies were all cancelled added nothing). */
  readonly onWorking?: (working: boolean, anyHere: boolean) => void;
  /** "Paste a link": absent = the list closes (the link field is right below, under More). */
  readonly onPasteLink?: () => void;
  /** Tests' clock for the pause between two asks of the jobs. */
  readonly wait?: (ms: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [lost, setLost] = useState(false);
  // A Cancel the daemon did not take: said beside the rows; the copy goes on and the row keeps its own state.
  const [cancelNote, setCancelNote] = useState<{ readonly id: number; readonly words: string } | null>(null);
  // Whose job each row is (only what is known: the press's account, or what the daemon put on the job; never guessed).
  const owners = useRef(new Map<number, { readonly accountId: string; readonly login: string }>());
  // After a 409: the new promise of an account, with the ids it holds; Try again presses ALL of them with it.
  const promised = useRef(
    new Map<string, { readonly placement: Placed; readonly ids: readonly number[]; readonly also: number }>(),
  );
  // The path each row last showed (the placement it was pressed with, or the job's own): a single Try again compares with it.
  const shownPaths = useRef(new Map<number, string>());
  // The daemon's job id of each row (what Cancel names), as the answers told it.
  const jobIds = useRef(new Map<number, string>());
  const alive = useRef(true);
  // The rows as the page draws them now, for the work that runs outside a render.
  const rowsNow = useRef<readonly CopyRow[] | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  rowsNow.current = shown?.rows;
  const mark = (id: number, state: CopyRow['state']): void =>
    setShown(current =>
      current === null
        ? current
        : { ...current, rows: current.rows.map(row => (row.id === id ? { ...row, state } : row)) },
    );
  const absorb = (answer: CopyAnswer): void => {
    const jobs = latestPerRepository(answer.jobs);
    for (const job of jobs) {
      if (job.account !== undefined)
        owners.current.set(job.repositoryId, { accountId: job.account, login: job.login ?? '' });
      if (job.path !== undefined) shownPaths.current.set(job.repositoryId, job.path);
      jobIds.current.set(job.repositoryId, job.id);
      mark(job.repositoryId, rowStateOf(job));
    }
    setShown(current => (current === null ? current : { ...current, words: answer.words }));
  };

  /** Asks the daemon for the project's jobs until none waits or runs; a failed ask keeps the rows and asks again later. */
  const follow = async (accountId: string, first: CopyAnswer): Promise<void> => {
    let jobs: readonly CopyJob[] = latestPerRepository(first.jobs);
    while (alive.current && jobs.some(job => STILL_GOING.has(job.state))) {
      await wait(POLL_MS);
      if (!alive.current) return;
      try {
        const answer = await readCopyState(client, accountId, project.id);
        setLost(false);
        absorb(answer);
        // A row that was next or copying and is no longer among the computer's jobs has ended (a restart cut it short): it must not stand still.
        const named = new Set(answer.jobs.map(job => job.repositoryId));
        const gone = (rowsNow.current ?? []).filter(
          row => (row.state.kind === 'copying' || row.state.kind === 'next') && !named.has(row.id),
        );
        if (gone.length > 0) {
          // The computer forgets ended jobs after ten minutes: a good copy must not be called broken. The project says first.
          const inProject = await repositoriesOfProject(client, project.id);
          if (inProject === undefined) {
            await wait(LOST_MS);
            continue;
          }
          const cut = halfCopiedWords(answer.words) ? ` ${answer.words}` : '';
          const goneIds = new Set(gone.map(row => row.id));
          setShown(current =>
            current === null
              ? current
              : {
                  ...current,
                  rows: current.rows.map(row => {
                    if (!goneIds.has(row.id)) return row;
                    const folder = shownPaths.current.get(row.id);
                    if (holdsRepository(inProject, row, folder))
                      return { ...row, state: { kind: 'here' as const, folder: folder ?? project.path } };
                    return {
                      ...row,
                      state: {
                        kind: 'failed' as const,
                        reason: `This copy is not running any more (Ferretry was restarted).${cut}`,
                      },
                    };
                  }),
                },
          );
        }
        const before = jobs.filter(job => job.state === 'here').length;
        jobs = latestPerRepository(answer.jobs);
        // A copy that just ended is a repository the project now has (and the account it linked): the page reads the project again.
        if (jobs.filter(job => job.state === 'here').length > before) onCloned();
      } catch {
        setLost(true);
        await wait(LOST_MS);
      }
    }
    if (alive.current) onCloned();
  };

  const resumed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resumed once, when the daemon's answer arrives.
  useEffect(() => {
    if (resume === null || resume === undefined || resumed.current) return;
    resumed.current = true;
    const jobs = latestPerRepository(resume.answer.jobs);
    for (const job of jobs) {
      if (job.path !== undefined) shownPaths.current.set(job.repositoryId, job.path);
      jobIds.current.set(job.repositoryId, job.id);
    }
    for (const job of jobs)
      if (job.account !== undefined)
        owners.current.set(job.repositoryId, { accountId: job.account, login: job.login ?? '' });
    setShown({
      login: jobs.find(job => job.login !== undefined)?.login ?? '',
      words: resume.answer.words,
      rows: jobs.map(job => ({
        id: job.repositoryId,
        owner: '',
        name:
          job.owner !== undefined && job.name !== undefined
            ? `${job.owner}/${job.name}`
            : (job.path?.split('/').at(-1) ?? `repository ${job.repositoryId}`),
        state: rowStateOf(job),
      })),
    });
    // The copies (or the computer's words) stand in the place of the open list; the list can be opened by hand beside them.
    if (jobs.length > 0 || halfCopiedWords(resume.answer.words)) setOpen(false);
    if (jobs.some(job => STILL_GOING.has(job.state))) void follow(resume.accountId, resume.answer);
  }, [resume]);
  const working = shown?.rows.some(row => row.state.kind !== 'here' && row.state.kind !== 'cancelled') ?? false;
  const anyHere = shown?.rows.some(row => row.state.kind === 'here') ?? false;
  useEffect(() => {
    onWorking?.(working, anyHere);
  }, [working, anyHere, onWorking]);

  /** One account's ticks, pressed with a placement that was SHOWN (the picker's, or the new one a 409 brought). */
  /** Presses ONE account's group (the ask and the press); following the jobs is one thing for the whole project, after every press went out. */
  const runGroup = async (
    accountId: string,
    ids: readonly number[],
    alsoTicked: number,
    placement: Placed | undefined,
  ): Promise<CopyAnswer | undefined> => {
    const target = { project: project.id };
    try {
      // The press itself always carries the drawn placement. A single Try again asks anew and compares with the path the row showed
      // last: the same = press at once; another = say it as after a 409 and wait for the press.
      const sent = placement ?? (await askPlacement(client, accountId, target, ids, alsoTicked));
      if (placement === undefined) {
        const moved = ids.filter(id => {
          const before = shownPaths.current.get(id);
          const now = sent.rows.find(one => one.id === id)?.path;
          return before !== undefined && now !== undefined && before !== now;
        });
        if (moved.length > 0) {
          promised.current.set(accountId, { placement: sent, ids, also: alsoTicked });
          for (const id of ids) {
            const now = sent.rows.find(one => one.id === id)?.path;
            mark(id, {
              kind: 'failed',
              reason: `It will lie in ${now ?? 'another place'} now. Try again goes on with this.`,
            });
            if (now !== undefined) shownPaths.current.set(id, now);
          }
          return undefined;
        }
      }
      for (const row of sent.rows) if (row.path !== undefined) shownPaths.current.set(row.id, row.path);
      const answer = await pressCopy(client, accountId, target, ids, alsoTicked, sent);
      absorb(answer);
      onCloned();
      return answer;
    } catch (cause) {
      const now = changedPlacement(cause);
      if (now !== undefined) {
        promised.current.set(accountId, { placement: now, ids, also: alsoTicked });
        for (const id of ids) {
          const row = now.rows.find(one => one.id === id);
          mark(id, {
            kind: 'failed',
            reason: `It changed: ${row?.words ?? (row?.path === undefined ? 'it is not where it was said' : `it will lie in ${row.path}`)}. Try again goes on with this.`,
          });
        }
      } else for (const id of ids) mark(id, { kind: 'failed', reason: reasonOf(cause) });
      return undefined;
    }
  };

  const add = async (picked: readonly PickedRepository[], groups?: readonly PressGroup[]): Promise<void> => {
    setBusy(true);
    setOpen(false);
    for (const one of picked)
      owners.current.set(one.repository.id, { accountId: one.account.id, login: one.account.login });
    setShown({
      login: picked[0]?.account.login ?? '',
      words: '',
      rows: picked.map(one => ({
        id: one.repository.id,
        owner: one.repository.owner,
        name: one.repository.name,
        state: { kind: 'next' },
      })),
    });
    const byAccount = new Map<string, number[]>();
    for (const one of picked)
      byAccount.set(one.account.id, [...(byAccount.get(one.account.id) ?? []), one.repository.id]);
    // EVERY group is pressed first (a page closed meanwhile still sent them all); then the one follow reads the jobs of all accounts.
    let last: { readonly accountId: string; readonly answer: CopyAnswer } | undefined;
    const order = groups === undefined ? [...byAccount.keys()] : groups.map(group => group.accountId);
    for (const accountId of order) {
      const ids = byAccount.get(accountId);
      if (ids === undefined) continue;
      const drawn = groups?.find(group => group.accountId === accountId);
      const answer = await runGroup(
        accountId,
        drawn?.ids ?? ids,
        drawn?.alsoTicked ?? picked.length - ids.length,
        drawn?.placement,
      );
      if (answer !== undefined) last = { accountId, answer };
    }
    if (last !== undefined) await follow(last.accountId, last.answer);
    setBusy(false);
  };

  /** Cancel: the daemon's DELETE with the job's own account, then its words as they stand (a part left in a folder is named). */
  const cancel = (id: number): void => {
    const owner = owners.current.get(id);
    const job = jobIds.current.get(id);
    if (owner === undefined || job === undefined) return;
    setCancelNote(null);
    void (async () => {
      try {
        const ended = await cancelCopy(client, owner.accountId, job);
        mark(id, rowStateOf(ended));
        const answer = await readCopyState(client, owner.accountId, project.id);
        if (alive.current) absorb(answer);
      } catch (cause) {
        // Not a failed copy: the row stays as it is, the page says so and asks the daemon how it stands.
        setCancelNote({ id, words: `Could not cancel: ${reasonOf(cause)} The copying goes on.` });
        try {
          const answer = await readCopyState(client, owner.accountId, project.id);
          if (alive.current) absorb(answer);
        } catch {
          // The next ask of the follow loop reads it again.
        }
      }
    })();
  };

  const pressThenFollow = async (
    accountId: string,
    ids: readonly number[],
    alsoTicked: number,
    placement: Placed | undefined,
  ): Promise<void> => {
    const answer = await runGroup(accountId, ids, alsoTicked, placement);
    if (answer !== undefined) await follow(accountId, answer);
  };

  const retry = (id: number): void => {
    const owner = owners.current.get(id);
    if (owner === undefined) return;
    const group = promised.current.get(owner.accountId);
    if (group?.ids.includes(id)) {
      promised.current.delete(owner.accountId);
      for (const one of group.ids) mark(one, { kind: 'next' });
      void pressThenFollow(owner.accountId, group.ids, group.also, group.placement);
      return;
    }
    mark(id, { kind: 'next' });
    void pressThenFollow(owner.accountId, [id], 0, undefined);
  };

  const cancellable = new Set(
    shown?.rows.filter(row => owners.current.has(row.id) && jobIds.current.has(row.id)).map(row => row.id) ?? [],
  );
  const retryable = new Set(shown?.rows.filter(row => owners.current.has(row.id)).map(row => row.id) ?? []);
  const copiesView =
    shown === null ? null : (
      <div className="grid gap-sm">
        {halfCopiedWords(shown.words) || shown.rows.some(row => problemRow(row.state.kind)) ? (
          <p className="m-0 text-meta text-warn" data-repo-copy-words="">
            {shown.words}
          </p>
        ) : null}
        {shown.rows.length === 0 ? null : (
          <RepositoryCopies
            rows={shown.rows}
            login={shown.login}
            onRetry={retry}
            onCancel={cancel}
            cancellable={cancellable}
            retryable={retryable}
            stillLinked={false}
          />
        )}
        {cancelNote === null ||
        !shown.rows.some(
          row => row.id === cancelNote.id && (row.state.kind === 'copying' || row.state.kind === 'next'),
        ) ? null : (
          <p className="m-0 text-meta text-warn" role="status" data-repo-cancel-failed="">
            {cancelNote.words}
          </p>
        )}
        {lost ? (
          <p className="m-0 text-meta text-muted" role="status" data-repo-connection-lost="">
            Connection lost. Asking again.
          </p>
        ) : null}
      </div>
    );

  // A project whose folder is itself a repository takes no further one into it: the line stands where the list or the button would.
  const isRepository = (project.repos ?? []).some(repo => repo.path === '.');
  const itself = (
    <p className="m-0 text-ui text-muted" data-project-is-repository="">
      This project is itself a repository, so no other goes into it. Make a project for the other one, or add its folder
      in this project's settings, under Repos from elsewhere.
    </p>
  );
  if (isRepository)
    return (
      <div className="grid gap-sm">
        {copiesView}
        {itself}
      </div>
    );
  if (!open)
    return (
      <div className="grid gap-sm">
        {copiesView}
        <button
          type="button"
          className="kt-btn min-h-[44px] w-fit"
          onClick={() => setOpen(true)}
          data-project-choose-github=""
        >
          Choose from GitHub
        </button>
      </div>
    );
  return (
    <div className="grid gap-sm" data-project-choose-open="">
      {copiesView}
      <OpenPicker
        client={client}
        daemon={daemon}
        project={project}
        busy={busy}
        onAdd={(picked, groups) => void add(picked, groups)}
        wait={wait}
        onPasteLink={onPasteLink ?? (() => setOpen(false))}
      />
    </div>
  );
}

/** The picker with the connected accounts read only once it is opened. */
function OpenPicker({
  client,
  daemon,
  project,
  busy,
  onAdd,
  onPasteLink,
  wait,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly wait: (ms: number) => Promise<void>;
  readonly project: ProjectInfo;
  readonly busy: boolean;
  readonly onAdd: (picked: readonly PickedRepository[], groups?: readonly PressGroup[]) => void;
  readonly onPasteLink: () => void;
}) {
  const accounts = useGitAccounts(client);
  const provided = useAppHook(daemon, PROJECTS_CONNECT_ACCOUNT_HOOK);
  return (
    <RepositoryPicker
      client={client}
      accounts={accounts}
      connectAccount={isProjectsConnectAccount(provided) ? provided : undefined}
      where="project"
      placement={{ kind: 'folder', folder: project.path }}
      ask={{ project: project.id }}
      context={NO_PROJECT_FACTS}
      memoryKey={`project-${project.id}`}
      busy={busy}
      wait={wait}
      onAdd={onAdd}
      onPasteLink={onPasteLink}
    />
  );
}
