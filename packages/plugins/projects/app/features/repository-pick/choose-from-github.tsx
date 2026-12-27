/**
 * "CHOOSE FROM GITHUB" under a project's repositories (More > Repositories): the repository picker, opened in place. Until the copy
 * queue is built on the daemon, the press clones each ticked repository by its address the way "Clone another repository" does (one
 * after the other, the daemon's own refusal quoted, what was cloned stays); the queue replaces this one function.
 */
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { cloneRepo } from '../clone-repo/clone-repo-api.ts';
import { useGitAccounts } from '../create-project/use-git-accounts.ts';
import { type PickedRepository, RepositoryPicker } from './repository-picker.tsx';

const NO_PROJECT_FACTS = { here: new Set<number>(), takenFolders: new Set<string>() } as const;

export function ChooseFromGithub({
  client,
  project,
  onCloned,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** The daemon cloned something: the page reads the registry again. */
  readonly onCloned: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const add = async (picked: readonly PickedRepository[]): Promise<void> => {
    setBusy(true);
    setRefusal(null);
    let cloned = 0;
    try {
      for (const one of picked) {
        await cloneRepo(client, project.id, one.repository.address);
        cloned += 1;
      }
      setOpen(false);
    } catch (cause) {
      setRefusal(`${cloned} of ${picked.length} cloned. The daemon refused the next one: ${reasonOf(cause)}`);
    } finally {
      setBusy(false);
      if (cloned > 0) onCloned();
    }
  };

  if (!open)
    return (
      <button
        type="button"
        className="kt-btn min-h-[44px] w-fit"
        onClick={() => setOpen(true)}
        data-project-choose-github=""
      >
        Choose from GitHub
      </button>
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
      {refusal === null ? null : (
        <p className="m-0 text-meta text-err" role="alert" data-project-choose-refused="">
          {refusal}
        </p>
      )}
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
