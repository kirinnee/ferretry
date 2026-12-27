/**
 * "CHOOSE FROM GITHUB" under a project's repositories (More > Repositories): the repository picker, opened in place. Until the copy
 * queue is built on the daemon, the press clones each ticked repository by its address the way "Clone another repository" does (one
 * after the other, the daemon's own refusal quoted, what was cloned stays); the queue replaces this one function.
 */
import { useRef, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { cloneRepo } from '../clone-repo/clone-repo-api.ts';
import { useGitAccounts } from '../create-project/use-git-accounts.ts';
import type { CopyRow } from './copies-model.ts';
import { RepositoryCopies } from './repository-copies.tsx';
import { type PickedRepository, RepositoryPicker } from './repository-picker.tsx';

const NO_PROJECT_FACTS = { here: new Set<number>(), takenFolders: new Set<string>() } as const;

export function ChooseFromGithub({
  client,
  project,
  onCloned,
  initiallyOpen = false,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** The daemon cloned something: the page reads the registry again. */
  readonly onCloned: () => void;
  /** The list stands open from the start (the empty project's question). */
  readonly initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [busy, setBusy] = useState(false);
  // The address each ticked repository is cloned from, by GitHub id (Try again clones that one anew).
  const addresses = useRef(new Map<number, string>());
  const [copies, setCopies] = useState<{ readonly login: string; readonly rows: readonly CopyRow[] } | null>(null);

  const mark = (id: number, state: CopyRow['state']): void =>
    setCopies(current =>
      current === null
        ? current
        : { ...current, rows: current.rows.map(row => (row.id === id ? { ...row, state } : row)) },
    );

  // One after the other: each row goes next, copying, then here or failed (Try again starts that one anew).
  const run = async (id: number): Promise<void> => {
    const address = addresses.current.get(id);
    if (address === undefined) return;
    mark(id, { kind: 'copying' });
    try {
      await cloneRepo(client, project.id, address);
      mark(id, { kind: 'here', folder: project.path });
      onCloned();
    } catch (cause) {
      mark(id, { kind: 'failed', reason: reasonOf(cause) });
    }
  };

  const add = async (picked: readonly PickedRepository[]): Promise<void> => {
    setBusy(true);
    setOpen(false);
    for (const one of picked) addresses.current.set(one.repository.id, one.repository.address);
    setCopies({
      login: picked[0]?.account.login ?? '',
      rows: picked.map(one => ({
        id: one.repository.id,
        owner: one.repository.owner,
        name: one.repository.name,
        state: { kind: 'next' },
      })),
    });
    for (const one of picked) await run(one.repository.id);
    setBusy(false);
  };

  const copiesView =
    copies === null ? null : <RepositoryCopies rows={copies.rows} login={copies.login} onRetry={id => void run(id)} />;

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
        onPasteLink={() => setOpen(false)}
      />
    </div>
  );
}

/** The picker with the connected accounts read only once it is opened. */
function OpenPicker({
  client,
  project,
  busy,
  onAdd,
  onPasteLink,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  readonly busy: boolean;
  readonly onAdd: (picked: readonly PickedRepository[]) => void;
  readonly onPasteLink: () => void;
}) {
  const accounts = useGitAccounts(client);
  return (
    <RepositoryPicker
      client={client}
      accounts={accounts}
      connectAccount={undefined}
      where="project"
      placement={{ kind: 'folder', folder: project.path }}
      ask={{ project: project.id }}
      context={NO_PROJECT_FACTS}
      memoryKey={`project-${project.id}`}
      busy={busy}
      onAdd={onAdd}
      onPasteLink={onPasteLink}
    />
  );
}
