/**
 * "A FOLDER THAT IS THERE ALREADY" (setup pages 7 and 8). Shown under the folder picker once a folder is open: the repositories found in it, which
 * connected account may use each, and one press, "Make it a project". The press sends what was SHOWN (the folder and the account on screen); it
 * asks nothing again. It is two calls: the project, then the account link. A failed link leaves the project made and offers only the link again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FolderReposAnswer, ProjectId, ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { reasonOf } from '../../lib/client.ts';
import { linkAccount, makeProject, type MakeResult, readFolderRepos } from './folder-repos-api.ts';
import { folderIsProject, planAccount, rowLine, rowState } from './folder-repos-model.ts';

export interface FolderReposCardProps {
  readonly client: ProjectsClient;
  /** The folder open in the picker. */
  readonly folder: string;
  /** The project was made (and linked to the account when `linked`): the flow goes on with it. */
  readonly onProject: (project: ProjectInfo, linked: boolean) => void;
  /** Open a project that is already there. */
  readonly onOpenProject: (projectId: ProjectId) => void;
}

type Read = { kind: 'reading' } | { kind: 'answer'; answer: FolderReposAnswer } | { kind: 'failed'; problem: string };

export function FolderReposCard({ client, folder, onProject, onOpenProject }: FolderReposCardProps) {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [pressed, setPressed] = useState<MakeResult | 'working' | undefined>(undefined);
  const latest = useRef(folder);
  latest.current = folder;

  useEffect(() => {
    setRead({ kind: 'reading' });
    setChosen(undefined);
    setPressed(undefined);
    let current = true;
    readFolderRepos(client, folder).then(
      answer => current && latest.current === folder && setRead({ kind: 'answer', answer }),
      cause => current && setRead({ kind: 'failed', problem: reasonOf(cause) }),
    );
    return () => {
      current = false;
    };
  }, [client, folder]);

  const press = useCallback(
    async (answer: FolderReposAnswer, account: string | undefined) => {
      setPressed('working');
      // What was SHOWN is what is sent: the folder the answer names and the account on screen.
      const result = await makeProject(client, { folder: answer.folder, account });
      setPressed(result);
      if (result.kind === 'made') onProject(result.project, account !== undefined);
    },
    [client, onProject],
  );

  if (read.kind === 'reading')
    return (
      <p className="m-0 text-meta text-muted" data-folder-repos="reading">
        Looking for repositories in this folder…
      </p>
    );
  if (read.kind === 'failed')
    return (
      <p className="m-0 text-meta text-muted" data-folder-repos="failed">
        Could not look in this folder: {read.problem}
      </p>
    );

  const { answer } = read;
  const existing = folderIsProject(answer);
  if (existing !== undefined)
    return (
      <div className="grid gap-sm" data-folder-repos="already">
        <p className="m-0 text-ui">
          {answer.project?.relation === 'same'
            ? 'This folder is already the project'
            : 'This folder is inside the project'}{' '}
          <strong>{existing.name}</strong>.
        </p>
        <button
          type="button"
          className="kt-btn min-h-control justify-self-start"
          onClick={() => onOpenProject(existing.id as ProjectId)}
        >
          Open {existing.name}
        </button>
      </div>
    );

  const plan = planAccount(answer);
  const suggested = plan.kind === 'one' ? plan.id : undefined;
  const account = chosen ?? suggested;
  const allElsewhere = answer.repos.length > 0 && answer.repos.every(repo => repo.project !== undefined);

  return (
    <section className="grid gap-sm" data-folder-repos="found" aria-label="Repositories in this folder">
      {answer.repos.length === 0 ? (
        <p className="m-0 text-ui text-muted">
          No git repository was found in this folder. You can still make it a project.
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-xs p-0">
          {answer.repos.map(repo => {
            const elsewhere = repo.project;
            return (
              <li key={repo.path} className="grid gap-0.5" data-folder-repo={repo.path}>
                <span className="mono text-ui break-all">{repo.remote ?? repo.name}</span>
                <span className="text-meta text-muted">{rowLine(rowState(repo, answer.accountsHidden))}</span>
                {elsewhere !== undefined && (
                  <button
                    type="button"
                    className="kt-btn kt-btn--sm justify-self-start"
                    onClick={() => onOpenProject(elsewhere.id as ProjectId)}
                  >
                    Open {elsewhere.name}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {answer.truncated && (
        <p className="m-0 text-meta text-faint">
          Ferretry did not see the whole folder, so there may be more repositories.
        </p>
      )}

      {plan.kind === 'pick' && (
        <label className="grid max-w-xs gap-1 text-ui text-muted">
          No one account can push to all of them. Link the project with
          <select
            className="kt-input min-h-control"
            value={account ?? ''}
            onChange={event => setChosen(event.target.value === '' ? undefined : event.target.value)}
          >
            <option value="">No account for now</option>
            {plan.options.map(option => (
              <option key={option.id} value={option.id}>
                {option.login}
              </option>
            ))}
          </select>
        </label>
      )}
      {plan.kind === 'one' && (
        <p className="m-0 text-meta text-muted" data-folder-account={plan.id}>
          Ferrets here will use <strong>{plan.login}</strong>.
        </p>
      )}
      {plan.kind === 'connect' && (
        <p className="m-0 text-meta text-muted" data-folder-account="connect">
          No connected account can reach these. Make the project now and connect one next.
        </p>
      )}

      {pressed !== undefined && pressed !== 'working' && pressed.kind === 'refused' && (
        <p className="m-0 text-meta text-danger" role="alert">
          The project was not made: {pressed.problem}
        </p>
      )}
      {pressed !== undefined && pressed !== 'working' && pressed.kind === 'made-unlinked' ? (
        <div className="grid gap-xs" role="alert">
          <p className="m-0 text-meta text-danger">
            The project was made, but linking {account ?? 'the account'} failed: {pressed.problem}
          </p>
          <button
            type="button"
            className="kt-btn min-h-control justify-self-start"
            onClick={() => {
              const project = pressed.project;
              if (account === undefined) return;
              setPressed('working');
              void linkAccount(client, project, account).then(result => {
                setPressed(result);
                if (result.kind === 'made') onProject(result.project, true);
              });
            }}
          >
            Try linking again
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="kt-btn min-h-control justify-self-start"
          disabled={pressed === 'working' || allElsewhere}
          onClick={() => void press(answer, account)}
        >
          Make it a project
        </button>
      )}
    </section>
  );
}
