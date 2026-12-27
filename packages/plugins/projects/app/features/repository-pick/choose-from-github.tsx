/**
 * "CHOOSE FROM GITHUB" under a project's repositories (More > Repositories) and on the empty project's question: the repository
 * picker, opened in place, and the copy it starts.
 *
 * The press is the DAEMON's copy: for each account that holds ticks the page asks the one placement question again (so the answer is
 * fresh and says how many are ticked at other accounts), then presses with that EXACT placement. When what was promised changed the
 * daemon answers 409 with the new placement: nothing was copied, the rows say where each will lie NOW, and Try again sends that new
 * promise (nothing is copied under a name that was not shown). Then the page asks the daemon for the jobs of the project until none
 * waits or runs; the jobs live there, so a page that comes back asks again.
 */
import { useAppHook } from '@ferretry/app';
import { useEffect, useRef, useState } from 'react';
import { isProjectsConnectAccount, type ProjectInfo, PROJECTS_CONNECT_ACCOUNT_HOOK } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { useGitAccounts } from '../create-project/use-git-accounts.ts';
import type { CopyRow } from './copies-model.ts';
import { changedPlacement, type CopyJob, pressCopy, readCopyState, rowStateOf } from './copy-api.ts';
import { askPlacement, type Placed } from './placement-api.ts';
import { RepositoryCopies } from './repository-copies.tsx';
import type { UnfinishedCopies } from './use-unfinished-copies.ts';
import { type PickedRepository, RepositoryPicker } from './repository-picker.tsx';

const NO_PROJECT_FACTS = { here: new Set<number>(), takenFolders: new Set<string>() } as const;
/** How often the page asks the daemon for the jobs while one waits or runs. */
const POLL_MS = 1500;
const STILL_GOING = new Set(['next', 'copying']);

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
  readonly onWorking?: (working: boolean) => void;
  /** "Paste a link": absent = the list closes (the link field is right below, under More). */
  readonly onPasteLink?: () => void;
  /** Tests' clock for the pause between two asks of the jobs. */
  readonly wait?: (ms: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [busy, setBusy] = useState(false);
  const [copies, setCopies] = useState<{ readonly login: string; readonly rows: readonly CopyRow[] } | null>(null);
  // What each ticked id belongs to (its account), and the new promise a 409 brought, for Try again.
  const groups = useRef(new Map<number, { account: PickedRepository['account']; owner: string }>());
  const promised = useRef(new Map<string, Placed>());

  const resumed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resumed once, when the daemon's answer arrives.
  useEffect(() => {
    if (resume === null || resume === undefined || resumed.current) return;
    resumed.current = true;
    for (const job of resume.answer.jobs)
      groups.current.set(job.repositoryId, {
        account: { id: resume.accountId, login: '' } as PickedRepository['account'],
        owner: '',
      });
    setCopies({
      login: '',
      rows: resume.answer.jobs.map(job => ({
        id: job.repositoryId,
        owner: '',
        name: job.path?.split('/').at(-1) ?? `repository ${job.repositoryId}`,
        state: rowStateOf(job),
      })),
    });
    if (resume.answer.jobs.some(job => STILL_GOING.has(job.state))) void follow(resume.accountId, resume.answer);
  }, [resume]);
  const working = copies?.rows.some(row => row.state.kind !== 'here' && row.state.kind !== 'cancelled') ?? false;
  useEffect(() => {
    onWorking?.(working);
  }, [working, onWorking]);

  const mark = (id: number, state: CopyRow['state']): void =>
    setCopies(current =>
      current === null
        ? current
        : { ...current, rows: current.rows.map(row => (row.id === id ? { ...row, state } : row)) },
    );
  const apply = (jobs: readonly CopyJob[]): void => {
    for (const job of jobs) mark(job.repositoryId, rowStateOf(job));
  };

  /** Asks the daemon for the project's jobs until none waits or runs. */
  const follow = async (accountId: string, first: { readonly jobs: readonly CopyJob[] }): Promise<void> => {
    let answer = first;
    while (answer.jobs.some(job => STILL_GOING.has(job.state))) {
      await wait(POLL_MS);
      answer = await readCopyState(client, accountId, project.id);
      apply(answer.jobs);
    }
    onCloned();
  };

  /** One account's ticks: ask, press with the exact placement, then follow the jobs until none waits. */
  const runGroup = async (accountId: string, ids: readonly number[], alsoTicked: number): Promise<void> => {
    const target = { project: project.id };
    try {
      const placement =
        promised.current.get(accountId) ?? (await askPlacement(client, accountId, target, ids, alsoTicked));
      promised.current.delete(accountId);
      const answer = await pressCopy(client, accountId, target, ids, alsoTicked, placement);
      apply(answer.jobs);
      onCloned();
      await follow(accountId, answer);
    } catch (cause) {
      const now = changedPlacement(cause);
      if (now !== undefined) {
        promised.current.set(accountId, now);
        for (const id of ids) {
          const row = now.rows.find(one => one.id === id);
          mark(id, {
            kind: 'failed',
            reason: `It changed: ${row?.words ?? (row?.path === undefined ? 'it is not where it was said' : `it will lie in ${row.path}`)}. Try again goes on with this.`,
          });
        }
      } else for (const id of ids) mark(id, { kind: 'failed', reason: reasonOf(cause) });
    }
  };

  const add = async (picked: readonly PickedRepository[]): Promise<void> => {
    setBusy(true);
    setOpen(false);
    for (const one of picked)
      groups.current.set(one.repository.id, { account: one.account, owner: one.repository.owner });
    setCopies({
      login: picked[0]?.account.login ?? '',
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
    for (const [accountId, ids] of byAccount) await runGroup(accountId, ids, picked.length - ids.length);
    setBusy(false);
  };

  const retry = (id: number): void => {
    const known = groups.current.get(id);
    if (known === undefined) return;
    mark(id, { kind: 'next' });
    void runGroup(known.account.id, [id], 0);
  };

  const copiesView =
    copies === null ? null : <RepositoryCopies rows={copies.rows} login={copies.login} onRetry={retry} />;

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
      <OpenPicker
        client={client}
        project={project}
        busy={busy}
        onAdd={picked => void add(picked)}
        daemon={daemon}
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
  readonly onAdd: (picked: readonly PickedRepository[]) => void;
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
