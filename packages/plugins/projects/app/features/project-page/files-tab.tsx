import { FolderTree } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { ProjectFiles } from '../../views/project-files.tsx';
import { fileAddressOf } from '../file-reader/file-address.ts';
import { ProjectFileView } from '../file-reader/project-file-view.tsx';
import { Section } from './section.tsx';

/**
 * THE FILES TAB: the project's own folder, never above it.
 *
 * THE FINDER READS THE PROJECT'S FOLDER, NOT THE FERRET LIST, so a failed or unread ferret list no longer hides it. Only
 * "Ask a ferret about this" on an open file depends on that list, and an UNREAD or FAILED list is not an absent ferret: the
 * page passes ferrets only when the list was read.
 */
export function FilesTab({
  client,
  daemon,
  project,
  ferrets,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly ferrets: readonly FerretRow[];
  readonly onNavigate: (to: string) => void;
}) {
  // The address names a file (`?file=`, read at draw time like the finder's `?find=`): it opens HERE, in the project, no ferret needed.
  const address = fileAddressOf(globalThis.location?.search ?? '');
  return (
    <Section icon={<FolderTree className="text-muted" size={16} aria-hidden="true" />} title="Files">
      {address === undefined ? (
        <ProjectFiles client={client} project={project} daemon={daemon} onNavigate={onNavigate} />
      ) : (
        <ProjectFileView
          key={`${project.id}|${address.path}`}
          client={client}
          daemon={daemon}
          project={project}
          address={address}
          ferrets={ferrets}
          onNavigate={onNavigate}
        />
      )}
    </Section>
  );
}
