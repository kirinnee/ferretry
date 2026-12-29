import { useLayoutMode } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { projectPath, projectsPath } from '../../lib/paths.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import type { FolderPresence } from '../move-folder/use-folder-present.ts';
import { isArchived } from '../archive/archive-model.ts';
import { ProjectSwitchHeading } from '../project-switch/project-switch-heading.tsx';
import { ProjectMore } from './project-more.tsx';

/** The longest name (in letters) that still stands whole on a 390 px phone beside "Start a ferret" (a five-letter name and a seven-letter one were cut there). */
export const PHONE_LONG_START_NAME = 4;

/**
 * THE HEAD OF A PROJECT'S PAGE: the way back, the whole name (with the pin and the switch sheet), the tabs, the gear (Settings), Start a ferret here and the
 * three dots on ONE line. On a phone it is TWO: the way back, the name, the gear, Start and the dots; under them the tabs alone. The three dots hold where the handle, the facts, Settings and Edit lanes went (`project-more.tsx`). A warning about the folder shows
 * under the line only when there is one. Pure drawing over what the page read.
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
  tabs,
  gear,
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
  /** The tab list, which stands on this line between the name and Start. */
  readonly tabs: ReactNode;
  /** The gear (Settings): beside Start on the first line. */
  readonly gear: ReactNode;
}) {
  const phone = useLayoutMode() === 'drawer';
  // Start and the three dots stand at one height: 28 px on a big screen, 44 under a finger.
  const target = phone ? 44 : 28;
  const archived = isArchived(project);
  // The sentence under the button is said only when it has something to warn about: "Starts in this project's folder" was every day's news.
  // While the check runs there is NO line (it came and went at every opening and moved everything under it): its words are the button's title.
  const note = archived
    ? 'Unarchive it to start a ferret'
    : folder === 'missing'
      ? 'The folder is missing: point the project at it first'
      : folder === 'failed'
        ? 'Could not check the folder, so a ferret cannot start yet.'
        : undefined;
  const wayAndName = (
    <div className={phone ? 'flex min-w-0 flex-1 items-center' : 'flex min-w-0 max-w-[40%] shrink items-center gap-sm'}>
      <button
        aria-label="Back to Projects"
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center text-muted hover:text-fg sm:min-h-0 sm:min-w-0"
        type="button"
        onClick={() => onBack(projectsPath(daemon))}
      >
        <ArrowLeft size={16} aria-hidden="true" />
        <span className="sr-only">Back to Projects</span>
      </button>
      <div className="min-w-0 flex-1">
        <ProjectSwitchHeading
          client={client}
          daemon={daemon}
          project={project}
          target={id => projectPath(daemon, id)}
          onNavigate={onNavigate}
          className="m-0 truncate font-display text-title font-bold tracking-display"
        />
      </div>
    </div>
  );
  return (
    <div className="grid min-w-0 gap-xs px-[16px] pt-[8px] md:px-0 md:pt-0" data-project-head="">
      <div className="flex min-w-0 items-center gap-sm">
        {wayAndName}
        {phone ? null : tabs}
        {gear}
        <button
          className="kt-btn kt-btn--sm shrink-0"
          style={{ height: target }}
          aria-label="Start a ferret here"
          data-project-start=""
          data-variant="primary"
          title={folder === 'checking' ? 'Checking that the folder is there…' : undefined}
          disabled={archived || folder !== 'present'}
          type="button"
          onClick={() => onNavigate(startFerretHref(daemon, project.path, runtime))}
        >
          {/* A phone: the NAME comes first (a seven-letter name stood as "Fe…" beside "Start a ferret"); only a very short name leaves room for the long words, else "Start"; the whole words stay the button's own (aria-label). */}
          <span aria-hidden="true" className="sm:hidden">
            {project.name.length <= PHONE_LONG_START_NAME ? 'Start a ferret' : 'Start'}
          </span>
          <span className="hidden sm:inline">Start a ferret here</span>
        </button>
        <ProjectMore
          daemon={daemon}
          project={project}
          boardOffered={boardOffered}
          onNavigate={onNavigate}
          target={target}
        />
      </div>
      {/* A phone: line two is the tabs alone, over the full width, the last one cut in half. */}
      {phone ? <div className="flex min-w-0">{tabs}</div> : null}
      {note === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-project-start-note={folder}>
          {note}
        </p>
      )}
      {folder === 'failed' && !archived && (
        <button
          className="kt-btn kt-btn--sm w-fit"
          type="button"
          data-project-folder-recheck=""
          onClick={onCheckFolderAgain}
        >
          Check again
        </button>
      )}
    </div>
  );
}
