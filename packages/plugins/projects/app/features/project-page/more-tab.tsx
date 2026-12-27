import { daemonSettingsHref, usePluginOffered } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { GitBranch, GitMerge, KanbanSquare, LayoutList, Link2, UserRound } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { ProjectBoardSwitch } from '../../views/project-board-switch.tsx';
import { ProjectProvenance } from '../../views/project-provenance.tsx';
import { ProjectRepos } from '../clone-repo/project-repos.tsx';
import { ProjectAccountLinks } from '../create-project/account-links.tsx';
import { ProjectMergingLine } from '../project-setup/merging-line.tsx';
import { projectPath } from '../../lib/paths.ts';
import { Section } from './section.tsx';
import { tabHref } from './tabs-model.ts';

/**
 * THE MORE TAB: what the project is made of and how it is set up: where it came from, its repositories, the GitHub
 * accounts it uses, who may merge, and (with Board on this daemon) the board switch. Then a few links to screens that
 * already exist elsewhere: the project's Releases and Issues (sections of its PRs tab) and the machine's ferret Limits.
 * Secrets, Tools and Snippets have no screen to link to yet (a declared gap), so they are not offered.
 */
export function MoreTab({
  client,
  daemon,
  project,
  boardOffered,
  prsOffered,
  onAccountsSaved,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly boardOffered: boolean;
  /** The PRs tab is drawn on this daemon: its Releases and Issues sections are there to link to. */
  readonly prsOffered: boolean;
  readonly onAccountsSaved: () => void;
  readonly onNavigate: (to: string) => void;
}) {
  const limitsOffered = usePluginOffered(daemon, 'terminals');
  const links = [
    ...(prsOffered
      ? [
          {
            id: 'releases',
            label: 'Releases',
            note: 'The latest release and what is waiting since',
            to: `${tabHref(projectPath(daemon, project.id), 'prs')}&section=releases`,
          },
          {
            id: 'issues',
            label: 'Issues',
            note: 'Open issues of this project’s repositories',
            to: `${tabHref(projectPath(daemon, project.id), 'prs')}&section=issues`,
          },
        ]
      : []),
    ...(limitsOffered
      ? [
          {
            id: 'limits',
            label: 'Ferret limits',
            note: 'What a ferret may use on this machine',
            to: daemonSettingsHref(daemon, 'terminals', 'limits'),
          },
        ]
      : []),
  ];
  return (
    <>
      <Section icon={<LayoutList className="text-muted" size={16} aria-hidden="true" />} title="Provenance">
        <ProjectProvenance project={project} />
        {project.lastActivity && <p className="m-0 text-meta text-muted">Project activity: {project.lastActivity}</p>}
      </Section>
      <Section icon={<GitBranch className="text-muted" size={16} aria-hidden="true" />} title="Repositories">
        <ProjectRepos key={project.id} client={client} daemon={daemon} project={project} onCloned={onAccountsSaved} />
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
      {links.length > 0 && (
        <Section icon={<Link2 className="text-muted" size={16} aria-hidden="true" />} title="Elsewhere">
          <ul className="m-0 grid list-none gap-xs p-0" data-project-more-links="">
            {links.map(link => (
              <li className="flex min-w-0" key={link.id}>
                <RouteLink
                  className="flex min-h-[44px] min-w-0 flex-1 flex-col items-start justify-center gap-0 rounded-panel border border-border-strong bg-surface-2 px-panel py-xs text-left no-underline"
                  data-project-more-link={link.id}
                  onNavigate={onNavigate}
                  to={link.to}
                >
                  <span className="text-ui font-medium text-fg">{link.label}</span>
                  <span className="text-meta text-muted">{link.note}</span>
                </RouteLink>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {/* With Board off on this daemon (the work switch) the page offers no trace of it. */}
      {boardOffered && (
        <Section icon={<KanbanSquare className="text-muted" size={16} aria-hidden="true" />} title="Board">
          <ProjectBoardSwitch client={client} projectId={project.id} />
        </Section>
      )}
    </>
  );
}
