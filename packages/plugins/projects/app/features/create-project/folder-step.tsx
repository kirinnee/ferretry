/**
 * STEP 1: WHERE. Pick a folder (or a place to clone into). The explorer is the picker; the folder that is open when Next is
 * pressed is the chosen one, so there is no separate "Use this folder" button to press first.
 */
import { ChoiceCards, StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { useLayoutMode } from '@ferretry/app/ui';
import { FolderOpen, GitBranch } from 'lucide-react';
import { useCallback, useId, useRef, useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import type { CommitResult } from '../folder-explorer/explorer-model.ts';
import { FolderPicker } from '../folder-explorer/folder-picker.tsx';
import { type CreateDraft, nextLine, projectFolder } from './create-project-model.ts';
import { CloneNote } from './clone-note.tsx';
import { FolderReposCard } from '../folder-repos/folder-repos-card.tsx';
import type { ProjectId, ProjectInfo } from '../../../contract/index.ts';

export interface FolderStepProps {
  readonly client: ProjectsClient;
  readonly draft: CreateDraft;
  readonly progress: StepProgressProps;
  readonly onDraftChange: (draft: CreateDraft) => void;
  readonly onNext: () => void;
  /** A project was made here by the one press of "a folder that is there already". */
  readonly onMade: (project: ProjectInfo, linked: boolean) => void;
  readonly onOpenProject: (projectId: ProjectId) => void;
}

const SOURCES = [
  {
    id: 'folder',
    title: 'A folder on this machine',
    line: 'Use a folder that is already here, or make a new one.',
    icon: <FolderOpen size={18} aria-hidden="true" />,
  },
  {
    id: 'clone',
    title: 'Clone a repository',
    line: 'Download a repository into a folder you pick.',
    icon: <GitBranch size={18} aria-hidden="true" />,
  },
] as const;

export function FolderStep({ client, draft, progress, onDraftChange, onNext, onMade, onOpenProject }: FolderStepProps) {
  const urlId = useId();
  // On a phone the cards drop their second line, so the folder list gets the room.
  const phone = useLayoutMode() === 'drawer';
  // The folder open in the explorer right now. Coming back from the next page reopens where the person was.
  const [opened, setOpened] = useState<string | null>(draft.folder);
  const onOpened = useCallback((path: string) => setOpened(path), []);
  // While the next folder is read the picker still shows the previous one: Next must not commit that old path.
  const [busy, setBusy] = useState(true);
  // Next opens a path that was typed and not sent first: found = that folder is the one, refused = the bar says why and the step stays.
  const commitRef = useRef<(() => Promise<CommitResult>) | null>(null);
  const target = opened === null ? null : projectFolder({ ...draft, folder: opened });

  return (
    <StepPageFrame
      title="Where is the project?"
      // On a phone the step is a whole page and the ferret waves beside the title, as on the first-run pages; in the desktop sheet (a dialog) it stays plain.
      {...(phone ? { pose: 'wave' as const } : {})}
      line={nextLine('where', draft.source)}
      progress={progress}
      next={{
        label: 'Next',
        disabled: target === null || busy,
        onClick: () => {
          if (opened === null || busy) return;
          void (commitRef.current?.() ?? Promise.resolve<CommitResult>({ ok: true, path: opened })).then(answer => {
            if (!answer.ok) return;
            onDraftChange({ ...draft, folder: answer.path });
            onNext();
          });
        },
      }}
    >
      <div className="grid max-w-[660px] gap-md" data-create-step="folder">
        <ChoiceCards
          label="Where the project comes from"
          options={phone ? SOURCES.map(({ line: _line, ...rest }) => rest) : SOURCES}
          value={draft.source}
          onChange={id => onDraftChange({ ...draft, source: id === 'clone' ? 'clone' : 'folder' })}
        />

        {draft.source === 'clone' && (
          <label className="grid min-w-0 max-w-xl gap-1 text-ui text-muted" htmlFor={urlId}>
            Repository address
            <input
              id={urlId}
              className="kt-input mono min-h-control w-full"
              value={draft.url}
              placeholder="https://github.com/you/project.git"
              autoComplete="off"
              spellCheck={false}
              onChange={event => onDraftChange({ ...draft, url: event.target.value })}
            />
          </label>
        )}
        {draft.source === 'clone' && <CloneNote />}

        {/* Cloning picks a place to put the project, not the project: only a folder that IS the project is warned about. */}
        <FolderPicker
          client={client}
          startAt={draft.folder ?? undefined}
          onOpened={onOpened}
          onBusyChange={setBusy}
          commitRef={commitRef}
          warnBroad={draft.source !== 'clone'}
        />

        {draft.source === 'folder' && opened !== null && !busy && (
          <FolderReposCard client={client} folder={opened} onProject={onMade} onOpenProject={onOpenProject} />
        )}

        {/* A folder is said by the bar above. A clone is not: the project lands in a folder the bar does not name. */}
        {target !== null && draft.source === 'clone' && (
          <p className="m-0 text-meta text-muted" data-create-chosen="">
            Will be cloned to: <span className="mono break-all text-fg">{target}</span>
          </p>
        )}
      </div>
    </StepPageFrame>
  );
}
