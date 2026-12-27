import type { ProjectInfo } from '../../contract/index.ts';
import { FileFinder } from '../features/file-finder/file-finder.tsx';
import { seedQuery } from '../features/file-finder/finder-model.ts';
import type { ProjectsClient } from '../lib/client.ts';

/** The address's own `?find=`, read at draw time: "Go to file" in the command bar arrives with the file it named. */
const addressSeed = (): string => seedQuery(globalThis.location?.search ?? '');

/**
 * A project's files (&F6061 U7): the finder over the project's folder. A chosen file opens in this same tab (`?file=`), read by
 * the daemon behind the file list's own privacy rules; no ferret is involved.
 *
 * The finder is keyed by what the address seeded it with, so arriving here again with another `?find=` starts it afresh.
 */
export function ProjectFiles({
  client,
  project,
  daemon,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly project: Pick<ProjectInfo, 'id' | 'path'>;
  readonly daemon: string;
  readonly onNavigate?: (to: string) => void;
}) {
  const seed = addressSeed();
  return (
    <div className="grid gap-sm" data-project-files={project.id}>
      <FileFinder
        key={`${project.id}|${seed}`}
        client={client}
        project={project}
        initialQuery={seed}
        daemon={daemon}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      />
    </div>
  );
}
