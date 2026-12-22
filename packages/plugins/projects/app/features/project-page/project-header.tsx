import { browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectLanesPath, projectPath, projectSettingsScreenPath, projectsPath } from '../../lib/paths.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import type { FolderPresence } from '../move-folder/use-folder-present.ts';
import { isArchived } from '../archive/archive-model.ts';
import { ProjectSwitchHeading } from '../project-switch/project-switch-heading.tsx';
import { HeaderFacts } from './header-facts.tsx';

/**
 * THE HEAD OF A PROJECT'S PAGE: the way back, the name (with the pin and the switch sheet), the facts under it and the
 * three things you do from here: Settings, Edit lanes, Start a ferret. Pure drawing over what the page read.
 */
export function ProjectHeader({
  client,
  daemon,
  project,
  runtime,
  boardOffered,
  folder,
  onCheckFolderAgain,
  onNavigate,
  onBack,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** The runtime a start begins with (the project's settings file), when it names one. */
  readonly runtime: string | undefined;
  /** Whether this daemon offers Board: the lane editor is Board's, so without it there is nothing for Edit lanes to open. */
  readonly boardOffered: boolean;
  /** What the page knows of the folder: a ferret starts only where it is CONFIRMED present; pending, failed and missing each say so. */
  readonly folder: FolderPresence;
  readonly onCheckFolderAgain: () => void;
  readonly onNavigate: (to: string) => void;
  readonly onBack: (to: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-md border-b border-border-strong pb-panel">
      <div className="grid min-w-0 gap-xs">
        <button
          className="w-fit text-meta text-muted hover:text-fg"
          type="button"
          onClick={() => onBack(projectsPath(daemon))}
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to Projects
        </button>
        <ProjectSwitchHeading
          client={client}
          daemon={daemon}
          project={project}
          target={id => projectPath(daemon, id)}
          onNavigate={onNavigate}
          className="m-0 font-display text-display font-bold tracking-display"
        />
        {project.handle === undefined ? null : (
          // The mark to paste into any message, written out and with a copy right beside it: copying needs no chat to be open.
          <div className="flex min-w-0 items-center gap-xs text-meta text-muted">
            <span className="min-w-0 font-mono [overflow-wrap:anywhere]" data-project-handle={project.handle}>
              +{project.handle}
            </span>
            <CopyButton
              label={`Copy +${project.handle}`}
              text={`+${project.handle}`}
              touch
              write={browserClipboardWriter()}
            />
          </div>
        )}
        <HeaderFacts project={project} />
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-start gap-md">
        <button
          className="kt-btn kt-btn--sm"
          type="button"
          data-project-settings-link={project.id}
          onClick={() => onNavigate(projectSettingsScreenPath(daemon, project.id))}
        >
          Settings
        </button>
        {boardOffered && (
          <button
            className="kt-btn kt-btn--sm"
            type="button"
            data-project-lanes-link={project.id}
            onClick={() => onNavigate(projectLanesPath(daemon, project.id))}
          >
            Edit lanes
          </button>
        )}
        <div className="grid min-w-0 max-w-full justify-items-start gap-1">
          <button
            className="kt-btn min-h-[44px] max-w-full justify-center"
            style={{ height: 'auto' }}
            data-project-start=""
            data-variant="primary"
            disabled={isArchived(project) || folder !== 'present'}
            type="button"
            onClick={() => onNavigate(startFerretHref(daemon, project.path, runtime))}
          >
            Start a ferret here
          </button>
          <p className="m-0 text-meta text-muted" data-project-start-note={folder}>
            {isArchived(project)
              ? 'Unarchive it to start a ferret'
              : folder === 'missing'
                ? 'The folder is missing: point the project at it first'
                : folder === 'checking'
                  ? 'Checking that the folder is there…'
                  : folder === 'failed'
                    ? 'Could not check the folder, so a ferret cannot start yet.'
                    : 'Starts in this project’s folder'}
          </p>
          {folder === 'failed' && !isArchived(project) && (
            <button
              className="kt-btn kt-btn--sm"
              type="button"
              data-project-folder-recheck=""
              onClick={onCheckFolderAgain}
            >
              Check again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
