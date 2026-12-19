/**
 * WHICH OF THIS MACHINE'S PROJECTS HAVE LOST THEIR FOLDER, read for the Projects list so a row can say "Folder not found" too
 * (not only the project's own page). One read per project (`GET /v1/projects/:id/folder`), again when a project's folder changes.
 * A read that fails says nothing: only a folder the daemon answered "not there" is ever marked.
 */
import { useEffect, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { readFolderStatus } from '../../lib/projects-api.ts';

const NONE: ReadonlySet<string> = new Set();

export function useMissingFolders(
  client: ProjectsClient | undefined,
  projects: readonly Pick<ProjectInfo, 'id' | 'path'>[],
): ReadonlySet<string> {
  const [missing, setMissing] = useState<ReadonlySet<string>>(NONE);
  // The projects as one comparable text: a new array of the same projects does not read again, a moved folder does.
  const key = projects.map(project => `${project.id}\n${project.path}`).join('\n\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `projects`
  useEffect(() => {
    if (client === undefined) return;
    let current = true;
    void Promise.all(
      projects.map(project =>
        readFolderStatus(client, project.id).then(
          status => (status.present ? [] : [project.id]),
          () => [],
        ),
      ),
    ).then(gone => {
      if (current) setMissing(gone.length === 0 ? NONE : new Set(gone.flat()));
    });
    return () => {
      current = false;
    };
  }, [client, key]);
  return client === undefined ? NONE : missing;
}
