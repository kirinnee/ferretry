/**
 * REPOS FROM ELSEWHERE (owner Q1: "one home folder, plus adding repos from elsewhere"): the git repositories outside the
 * project's folder that belong to it. The list is the project's own record; "Add a repo from elsewhere" opens the folder
 * explorer, and a folder the daemon refuses (not a repo, or another project's) is quoted in its own words.
 */
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { FolderPicker } from '../folder-explorer/folder-picker.tsx';
import { addExtraRepo, removeExtraRepo } from './extra-repos-api.ts';

export interface ExtraReposSectionProps {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  /** Called after the daemon changed the list: the screen reads the registry again. */
  readonly onChanged: () => void;
}

export function ExtraReposSection({ client, project, onChanged }: ExtraReposSectionProps) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const extras = project.extraRepos ?? [];

  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setRefusal(null);
    try {
      await work();
      setPicking(false);
      onChanged();
    } catch (cause) {
      setRefusal(reasonOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-sm" data-extra-repos="">
      <p className="m-0 text-ui font-semibold text-fg">Repos from elsewhere</p>
      {extras.length === 0 ? (
        <p className="m-0 text-meta text-muted" data-extra-repos-empty="">
          None yet. Add a repo that lives outside this project's folder.
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-xs p-0">
          {extras.map(extra => (
            <li
              key={extra.path}
              className="flex min-w-0 items-center justify-between gap-sm rounded-control bg-surface-2 px-sm py-xs"
              data-extra-repo-row=""
            >
              <span className="mono break-all text-ui text-fg">{extra.path}</span>
              <button
                type="button"
                className="kt-btn min-h-control shrink-0"
                disabled={busy}
                onClick={() => void change(() => removeExtraRepo(client, project.id, extra.path))}
                data-extra-repo-remove=""
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {refusal === null ? null : (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-extra-repos-refusal="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {refusal}
        </p>
      )}
      {picking ? (
        <div className="grid gap-sm" data-extra-repos-picker="">
          <FolderPicker
            client={client}
            chooseLabel="Add this repo"
            onChoose={path => void change(() => addExtraRepo(client, project.id, path))}
          />
          <button
            type="button"
            className="kt-btn min-h-control justify-self-start"
            disabled={busy}
            onClick={() => setPicking(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="kt-btn min-h-control justify-self-start"
          onClick={() => setPicking(true)}
          data-extra-repos-add=""
        >
          Add a repo from elsewhere
        </button>
      )}
    </div>
  );
}
