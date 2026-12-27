import { useAppHook } from '@ferretry/app';
import { FERRETS_FILE_READER_HOOK, FERRETS_PLUGIN, isFerretsFileReader } from '@ferretry/core-ferrets/contract';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { RouteLink } from '@ferretry/app/ui';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { projectPath } from '../../lib/paths.ts';
import { filesHref, tabHref } from '../project-page/tabs-model.ts';
import { AskFerretMenu } from './ask-ferret-menu.tsx';
import type { FileAddress } from './file-address.ts';

/** Said where the viewer is not offered: no second reader is drawn by this plugin. */
const NO_VIEWER_WORDS = 'Files cannot be opened here: this machine has no file viewer.';

/**
 * ONE PROJECT FILE, OPEN IN THE PROJECT'S FILES TAB (no ferret needed). The viewer is Ferrets' own (`ferrets.file-reader`, a
 * hook this plugin only ASKS for): read only, with marked lines and Copy, and this page adds "Ask a ferret about this" beside
 * them. Where Ferrets does not offer the viewer the page says so and reads nothing itself.
 */
export function ProjectFileView({
  daemon,
  project,
  address,
  ferrets,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly address: FileAddress;
  readonly ferrets: readonly FerretRow[];
  readonly onNavigate: (to: string) => void;
}) {
  const provided = useAppHook(daemon, FERRETS_FILE_READER_HOOK, FERRETS_PLUGIN);
  const reader = isFerretsFileReader(provided) ? provided : undefined;
  const projectHref = projectPath(daemon, project.id);
  return (
    <div className="grid min-w-0 max-w-full gap-sm" data-project-file={address.path}>
      {reader === undefined ? (
        <p className="m-0 text-ui text-muted" role="status" data-project-file-no-viewer="">
          {NO_VIEWER_WORDS}
        </p>
      ) : (
        (reader.render({
          projectId: project.id,
          path: address.path,
          ...(address.selection === undefined ? {} : { selection: address.selection }),
          lead: (
            <RouteLink
              to={address.find === undefined ? tabHref(projectHref, 'files') : filesHref(projectHref, address.find)}
              onNavigate={onNavigate}
              className="inline-flex size-control shrink-0 items-center justify-center rounded-control text-accent hover:bg-surface-2"
              aria-label="Back to the files"
              title="Back to the files"
              data-project-file-back=""
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </RouteLink>
          ),
          renderAsk: about => (
            <AskFerretMenu
              daemon={daemon}
              folder={project.path}
              ferrets={ferrets}
              about={about}
              onNavigate={onNavigate}
            />
          ),
        }) as ReactNode)
      )}
    </div>
  );
}
