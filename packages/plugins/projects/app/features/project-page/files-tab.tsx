import { FolderTree } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { ProjectFiles } from '../../views/project-files.tsx';
import { Section } from './section.tsx';

/**
 * THE FILES TAB: the project's own folder, never above it.
 *
 * THE FINDER READS THE PROJECT'S FOLDER, NOT THE FERRET LIST, so a failed or unread ferret list no longer hides it. Only
 * the link into a ferret's browser depends on that list, and an UNREAD or FAILED list is not an absent ferret: the page
 * passes a ferret only when the list was read and holds one.
 */
export function FilesTab({
  client,
  daemon,
  project,
  ferret,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly ferret: FerretRow | null;
  readonly onNavigate: (to: string) => void;
}) {
  return (
    <Section icon={<FolderTree className="text-muted" size={16} aria-hidden="true" />} title="Files">
      <ProjectFiles client={client} project={project} daemon={daemon} ferret={ferret} onNavigate={onNavigate} />
    </Section>
  );
}
