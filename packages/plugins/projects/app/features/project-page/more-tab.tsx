import { GitBranch, GitMerge, KanbanSquare, LayoutList, UserRound } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { ProjectBoardSwitch } from '../../views/project-board-switch.tsx';
import { ProjectProvenance } from '../../views/project-provenance.tsx';
import { ProjectRepos } from '../clone-repo/project-repos.tsx';
import { ProjectAccountLinks } from '../create-project/account-links.tsx';
import { ProjectMergingLine } from '../project-setup/merging-line.tsx';
import { Section } from './section.tsx';

/**
 * THE MORE TAB: what the project is made of and how it is set up: where it came from, its repositories, the GitHub
 * accounts it uses, who may merge, and (with Board on this daemon) the board switch.
 */
export function MoreTab({
  client,
  project,
  boardOffered,
  onAccountsSaved,
}: {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  readonly boardOffered: boolean;
  readonly onAccountsSaved: () => void;
}) {
  return (
    <>
      <Section icon={<LayoutList className="text-muted" size={16} aria-hidden="true" />} title="Provenance">
        <ProjectProvenance project={project} />
        {project.lastActivity && <p className="m-0 text-meta text-muted">Project activity: {project.lastActivity}</p>}
      </Section>
      <Section icon={<GitBranch className="text-muted" size={16} aria-hidden="true" />} title="Repositories">
        <ProjectRepos key={project.id} client={client} project={project} onCloned={onAccountsSaved} />
      </Section>
      <Section icon={<UserRound className="text-muted" size={16} aria-hidden="true" />} title="GitHub accounts">
        {/* Keyed by project: same-daemon navigation reuses this tree, and an open editor's draft must not follow the
            person to the next project (its save would write the previous project's picks to the new id). */}
        <ProjectAccountLinks
          key={project.id}
          client={client}
          project={project}
          edit={{ projectId: project.id, onSaved: onAccountsSaved }}
        />
      </Section>
      <Section icon={<GitMerge className="text-muted" size={16} aria-hidden="true" />} title="Merging">
        <ProjectMergingLine key={project.id} client={client} projectId={project.id} />
      </Section>
      {/* With Board off on this daemon (the work switch) the page offers no trace of it. */}
      {boardOffered && (
        <Section icon={<KanbanSquare className="text-muted" size={16} aria-hidden="true" />} title="Board">
          <ProjectBoardSwitch client={client} projectId={project.id} />
        </Section>
      )}
    </>
  );
}
