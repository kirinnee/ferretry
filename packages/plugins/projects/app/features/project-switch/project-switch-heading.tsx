/**
 * THE PROJECT'S NAME AS A BUTTON: tap it and the switch sheet opens (Projects design, "Moving around"). Drawn where a
 * project screen shows the name, so every project screen switches the same way. A pick goes to `target(projectId)`: the
 * same screen of the other project.
 */
import { useLayoutMode } from '@ferretry/app/ui';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { useProjects } from '../../hooks/use-projects.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectsStoreFor } from '../../views/context.ts';
import { useProjectPins } from './pins-store.ts';
import { ProjectSwitchSheet } from './project-switch-sheet.tsx';
import { useProjectOpened } from './opened-store.ts';

export function ProjectSwitchHeading({
  client,
  daemon,
  project,
  target,
  onNavigate,
  as: Tag = 'h1',
  className,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** Where picking `projectId` goes. */
  readonly target: (projectId: string) => string;
  readonly onNavigate: (to: string) => void;
  readonly as?: 'h1' | 'p';
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  const projects = useProjects(projectsStoreFor(client));
  const { pins, toggle } = useProjectPins();
  const opened = useProjectOpened(daemon, project.id);
  const phone = useLayoutMode() === 'drawer';
  return (
    <>
      <Tag className={className}>
        <button
          type="button"
          className="inline-flex min-h-[44px] max-w-full items-center gap-xs rounded-control text-left hover:text-accent"
          style={{ font: 'inherit', letterSpacing: 'inherit', color: 'inherit' }}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${project.name}, switch project`}
          data-project-switch-open=""
          onClick={() => setOpen(true)}
        >
          {/* On a phone a long name is cut with dots (the whole name is its tooltip and its aria-label) so the head stays ONE line. */}
          <span
            className={phone ? 'min-w-0 truncate' : 'min-w-0 [overflow-wrap:anywhere]'}
            title={phone ? project.name : undefined}
          >
            {project.name}
          </span>
          <ChevronDown className="shrink-0 text-muted" size={18} aria-hidden="true" />
        </button>
      </Tag>
      <ProjectSwitchSheet
        open={open}
        onClose={() => setOpen(false)}
        presentation={phone ? 'sheet' : 'dialog'}
        projects={projects}
        pins={pins}
        opened={opened}
        daemon={daemon}
        currentId={project.id}
        onTogglePin={toggle}
        onPick={projectId => {
          setOpen(false);
          if (projectId !== project.id) onNavigate(target(projectId));
        }}
      />
    </>
  );
}
