import { RouteLink } from '@ferretry/app/ui';
import type { ProjectInfo } from '../../contract/index.ts';
import { FileFinder } from '../features/file-finder/file-finder.tsx';
import { seedQuery } from '../features/file-finder/finder-model.ts';
import type { ProjectsClient } from '../lib/client.ts';
import type { FerretRow } from '../lib/ferrets.ts';
import { ferretPath } from '../lib/paths.ts';

/** The address's own `?find=`, read at draw time: "Go to file" in the command bar arrives with the file it named. */
const addressSeed = (): string => seedQuery(globalThis.location?.search ?? '');

/**
 * A project's files (&F6061 U7): the finder over the project's folder, then, when a ferret works there, a way into that
 * ferret's file browser, which is where a file is opened (every read of content is the ferret page's, re-checked there).
 *
 * The finder is keyed by what the address seeded it with, so arriving here again with another `?find=` starts it afresh.
 */
export function ProjectFiles({
  client,
  project,
  ferrets,
  daemon,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly project: Pick<ProjectInfo, 'id' | 'path'>;
  /** The ferrets working in this project, newest first (none while the list is unread, failed or empty). */
  readonly ferrets: readonly FerretRow[];
  readonly daemon: string;
  readonly onNavigate?: (to: string) => void;
}) {
  const seed = addressSeed();
  const newest = ferrets[0];
  return (
    <div className="grid gap-sm" data-project-files={project.id}>
      <FileFinder
        key={`${project.id}|${seed}`}
        client={client}
        project={project}
        initialQuery={seed}
        opensIn={newest === undefined ? null : { daemon, ferrets }}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      />
      {newest !== undefined && (
        <p className="m-0 text-meta text-muted" data-project-files-ferret={newest.id}>
          A file opens in the ferret whose folder holds it; a file none holds copies its path. The most recent ferret
          here:{' '}
          <RouteLink
            to={ferretPath(daemon, newest.id)}
            {...(onNavigate === undefined ? {} : { onNavigate })}
            className="w-fit text-accent underline-offset-4 hover:underline"
          >
            the files of {newest.name}
          </RouteLink>
          .
        </p>
      )}
    </div>
  );
}
