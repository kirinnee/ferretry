/**
 * "PROJECT" ON THE WHERE-IT-WORKS FIELD: the project the ferret will start in, drawn as a CHIP (name, its repository line,
 * a chevron). Tapping the chip opens the SAME switch sheet the project pages use (search, then Pinned, Recent and All; a
 * bottom sheet on a phone, a dialog elsewhere), so the composer picks a project the way every other screen does and a pin
 * made here is the pin made there. A row picks the project's folder. Linking a GitHub account is the project's own page and
 * settings, not this chip's.
 */
import { useLayoutMode } from '@ferretry/app/ui';
import { ChevronDown, FolderOpen } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import type { ProjectInfo } from '../../contract/index.ts';
import { deviceOpened } from '../features/project-switch/opened-store.ts';
import { useProjectPins } from '../features/project-switch/pins-store.ts';
import { ProjectSwitchSheet } from '../features/project-switch/project-switch-sheet.tsx';
import { projectLine } from '../lib/project-line.ts';

export interface WhereProjectProps {
  /** The daemon these projects are on: a pin names one project on one machine. */
  readonly daemon: string;
  readonly projects: readonly ProjectInfo[];
  readonly id: string;
  readonly value: string;
  readonly onPick: (folder: string) => void;
}

export function WhereProject({ daemon, projects, id, value, onPick }: WhereProjectProps) {
  const [open, setOpen] = useState(false);
  const { pins, toggle } = useProjectPins();
  // Read only: starting a ferret is not opening a project, so the composer never marks one as opened.
  const opened = useSyncExternalStore(deviceOpened.subscribe, deviceOpened.snapshot);
  const phone = useLayoutMode() === 'drawer';
  const selected = projects.find(project => project.path === value);
  return (
    <div data-new-ferret-where-project="">
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="kt-btn !h-14 min-h-[44px] max-w-full justify-start gap-sm py-1 text-left align-top"
        data-where-project-chip={selected === undefined ? 'empty' : 'set'}
        data-where-project-trigger=""
        id={id}
        onClick={() => setOpen(current => !current)}
        type="button"
      >
        <FolderOpen aria-hidden="true" className="shrink-0 text-muted" size={16} />
        <span className="grid min-w-0">
          <span className={selected === undefined ? 'truncate text-muted' : 'truncate font-medium text-fg'}>
            {selected?.name ?? 'Choose a project'}
          </span>
          {selected === undefined ? null : (
            <span className="truncate text-meta font-normal text-muted" title={selected.path}>
              {projectLine(selected)}
            </span>
          )}
        </span>
        <ChevronDown aria-hidden="true" className="shrink-0 text-faint" size={16} />
      </button>
      <ProjectSwitchSheet
        open={open}
        onClose={() => setOpen(false)}
        presentation={phone ? 'sheet' : 'dialog'}
        projects={projects}
        pins={pins}
        opened={opened}
        daemon={daemon}
        currentId={selected?.id ?? ''}
        onTogglePin={toggle}
        onPick={projectId => {
          const picked = projects.find(project => project.id === projectId);
          setOpen(false);
          if (picked !== undefined) onPick(picked.path);
        }}
      />
    </div>
  );
}
