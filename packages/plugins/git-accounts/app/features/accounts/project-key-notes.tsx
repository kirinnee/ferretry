/**
 * What an account row says about the keys Ferretry made for projects: the keys, the one manual step on SAML-SSO
 * organisations, the deletions that are waiting for GitHub, and the keys that could not be made. Public facts only.
 */
import { ExternalLink } from '@ferretry/app/ui';
import {
  GITHUB_KEYS_URL,
  type GitPendingKeyDelete,
  type GitProjectKey,
  type GitProjectKeyProblem,
} from '../../../contract/index.ts';

export interface ProjectKeyNotesProps {
  readonly login: string;
  readonly made: readonly GitProjectKey[];
  readonly waiting: readonly GitPendingKeyDelete[];
  readonly problems: readonly GitProjectKeyProblem[];
}

/** The words a project's setup screen shows too (one place, so the two never differ). */
function ProjectKeySentence({ login }: { readonly login: string }) {
  return (
    <>
      Ferretry made a key for this project on @{login}. On SAML-SSO orgs, authorise it once:{' '}
      <ExternalLink href={GITHUB_KEYS_URL} className="text-accent underline">
        github.com/settings/keys
      </ExternalLink>
      .
    </>
  );
}

export function ProjectKeyNotes({ login, made, waiting, problems }: ProjectKeyNotesProps) {
  if (made.length === 0 && waiting.length === 0 && problems.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-cell leading-base text-muted" data-testid="project-key-notes">
      {made.length === 0 ? null : (
        <p className="m-0" data-project-key-sentence="">
          <ProjectKeySentence login={login} /> Projects: {made.map(key => key.projectName).join(', ')}.
        </p>
      )}
      {waiting.length === 0 ? null : (
        <p className="m-0 text-warn" role="status" data-project-key-waiting={String(waiting.length)}>
          {waiting.length === 1 ? '1 key' : `${String(waiting.length)} keys`} could not be deleted on GitHub yet
          (offline or signed out). Ferretry tries again on its own. To remove {waiting.length === 1 ? 'it' : 'them'}{' '}
          now, delete {[...new Set(waiting.map(entry => entry.title))].join(', ')} at github.com/settings/keys.
        </p>
      )}
      {problems.map(problem => (
        <p className="m-0 text-warn" role="status" key={problem.projectId} data-project-key-problem={problem.projectId}>
          A project’s key could not be made: {problem.message}
        </p>
      ))}
    </div>
  );
}
