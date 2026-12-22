/**
 * "PROJECT" ON THE WORKS IN FIELD: the project the ferret will start in, drawn as a picker like the ones beside it (the name,
 * muted on the same line its repository, a chevron). Pressing it opens the SAME switch sheet the project pages use (search,
 * then Pinned, Recent and All; a bottom sheet on a phone, a dialog elsewhere), so New ferret picks a project the way every
 * other screen does and a pin made here is the pin made there. A row picks the project's folder. Under the picker the chosen
 * project offers "Link GitHub" (or "GitHub accounts" once linked): the same account-links editor the project pages use, with
 * the same passkey step-up, opened in a dialog (a sheet on a phone) so a person starting a ferret never leaves the draft
 * and the form does not move.
 */
import { useLayoutMode } from '@ferretry/app/ui';
import { type ReactNode, useState, useSyncExternalStore } from 'react';
import type { ProjectInfo, ProjectsConnectAccount } from '../../contract/index.ts';
import { ProjectAccountLinks } from '../features/create-project/account-links.tsx';
import type { ProjectsClient } from '../lib/client.ts';
import { deviceOpened } from '../features/project-switch/opened-store.ts';
import { useProjectPins } from '../features/project-switch/pins-store.ts';
import { ProjectSwitchSheet } from '../features/project-switch/project-switch-sheet.tsx';
import { projectLine } from '../lib/project-line.ts';
import type { ProjectsStore } from '../lib/projects-store.ts';
import { WHERE_LINK, WhereControl } from './new-ferret-where-control.tsx';
import { WhereSurface } from './new-ferret-where-surface.tsx';

export interface WhereProjectProps {
  readonly client: ProjectsClient;
  readonly store: ProjectsStore;
  /** Git accounts' connect card on this machine, when it has one (the same one the create flow mounts). */
  readonly connectAccount: ProjectsConnectAccount | undefined;
  /** The daemon these projects are on: a pin names one project on one machine. */
  readonly daemon: string;
  readonly projects: readonly ProjectInfo[];
  readonly id: string;
  readonly value: string;
  readonly onPick: (folder: string) => void;
  /** The way to the other way of choosing, first in the line under the control. */
  readonly other: ReactNode;
}

export function WhereProject({
  client,
  store,
  connectAccount,
  daemon,
  projects,
  id,
  value,
  onPick,
  other,
}: WhereProjectProps) {
  const [open, setOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  const { pins, toggle } = useProjectPins();
  // Read only: starting a ferret is not opening a project, so the composer never marks one as opened.
  const opened = useSyncExternalStore(deviceOpened.subscribe, deviceOpened.snapshot);
  const phone = useLayoutMode() === 'drawer';
  const selected = projects.find(project => project.path === value);
  const linked = (selected?.accounts ?? []).length > 0;
  return (
    <div data-new-ferret-where-project="">
      <WhereControl
        detail={selected === undefined ? undefined : projectLine(selected)}
        id={id}
        links={
          <>
            {other}
            {selected === undefined ? null : (
              <button
                aria-expanded={linking}
                aria-haspopup="dialog"
                className={WHERE_LINK}
                data-where-link-github={selected.id}
                onClick={() => setLinking(true)}
                type="button"
              >
                {linked ? 'GitHub accounts' : 'Link GitHub'}
              </button>
            )}
          </>
        }
        marks={{
          'data-where-project-chip': selected === undefined ? 'empty' : 'set',
          'data-where-project-trigger': '',
        }}
        name={selected?.name}
        onPress={() => setOpen(current => !current)}
        open={open}
        path={selected?.path ?? ''}
        placeholder="Choose a project"
      />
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
          // Another project's account panel is not this one's.
          if (picked?.id !== selected?.id) setLinking(false);
          if (picked !== undefined) onPick(picked.path);
        }}
      />
      <WhereSurface
        onClose={() => setLinking(false)}
        open={selected !== undefined && linking}
        title={`GitHub accounts: ${selected?.name ?? ''}`}
      >
        {selected === undefined ? null : (
          <div data-where-link-panel={selected.id}>
            <ProjectAccountLinks
              client={client}
              connect={{ provided: connectAccount }}
              edit={{ projectId: selected.id, onSaved: () => void store.refresh().catch(() => {}) }}
              project={selected}
              startEditing={!linked}
            />
          </div>
        )}
      </WhereSurface>
    </div>
  );
}
