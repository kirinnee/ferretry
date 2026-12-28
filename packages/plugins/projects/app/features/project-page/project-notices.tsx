import { useAppHook } from '@ferretry/app';
import { useState } from 'react';
import {
  isProjectsConnectAccount,
  type MoveProjectAnswer,
  type ProjectInfo,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectPath } from '../../lib/paths.ts';
import { isBroadRootSpelling } from '../../lib/registration-model.ts';
import { HomeFolderWarning } from '../../views/home-folder-warning.tsx';
import { ArchivedBanner } from '../archive/archived-banner.tsx';
import { isArchived } from '../archive/archive-model.ts';
import { CreateProjectFlow } from '../create-project/create-project-flow.tsx';
import { FolderMissing } from '../move-folder/folder-missing.tsx';
import { MovedNotice } from '../move-folder/moved-notice.tsx';
import type { useFolderPresence } from '../move-folder/use-folder-present.ts';
import { SetupBanner } from '../project-setup/setup-banner.tsx';
import { needsSetup } from '../project-setup/settings-model.ts';
import type { useProjectSettings } from '../project-setup/use-project-settings.ts';

/**
 * EVERYTHING THE PAGE SAYS ABOUT THE STATE OF THE PROJECT ITSELF, above its tabs: a home folder used as a project, an
 * archived one, a folder that went missing (and what moving it repaired), and a setup that was never finished (with the
 * steps to finish it). Each notice is its own component; this only decides which are on the page.
 */
export function ProjectNotices({
  client,
  daemon,
  project,
  settings,
  folder,
  questionShown = false,
  onChanged,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly settings: ReturnType<typeof useProjectSettings>;
  /** Whether the project's folder is there: read once by the page, which the header's Start also follows. */
  readonly folder: ReturnType<typeof useFolderPresence>;
  /** The page already asks which repositories belong here: that is the unfinished setup, so the banner would say it twice. */
  readonly questionShown?: boolean;
  /** The registry changed (unarchived, moved): the page reads it again. */
  readonly onChanged: () => void;
  readonly onNavigate: (to: string) => void;
}) {
  const [finishing, setFinishing] = useState(false);
  // What the last move said about the project's linked worktrees (repaired, left); shown once the page reads the new folder.
  const [moveNote, setMoveNote] = useState<MoveProjectAnswer | null>(null);
  const connectProvided = useAppHook(daemon, PROJECTS_CONNECT_ACCOUNT_HOOK);
  const connectAccount = isProjectsConnectAccount(connectProvided) ? connectProvided : undefined;
  return (
    <>
      {/* Computed from the folder, never stored: a project that already is the home folder says so every time it is opened. */}
      {isBroadRootSpelling(project.path) && <HomeFolderWarning />}

      {isArchived(project) && <ArchivedBanner client={client} project={project} onUnarchived={onChanged} />}

      {folder.presence === 'missing' && (
        <FolderMissing
          client={client}
          project={project}
          onMoved={answer => {
            setMoveNote(answer);
            onChanged();
          }}
        />
      )}
      {moveNote === null ? null : <MovedNotice answer={moveNote} />}

      {!questionShown && settings.reading.phase === 'ready' && needsSetup(settings.reading.settings) && (
        <SetupBanner name={project.name} onOpenSteps={() => setFinishing(true)} />
      )}
      {finishing && (
        <CreateProjectFlow
          client={client}
          existing={project}
          status={null}
          onRegister={() => Promise.resolve(false)}
          onClose={() => {
            setFinishing(false);
            settings.reload();
          }}
          daemon={daemon}
          projectHref={id => projectPath(daemon, id)}
          onNavigate={onNavigate}
          {...(connectAccount === undefined ? {} : { connectAccount })}
        />
      )}
    </>
  );
}
