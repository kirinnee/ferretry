/**
 * "WHERE IT WORKS" ON THE NEW FERRET PAGE: the panel Projects puts in Ferrets' `ferrets.new-ferret-project` slot. A clear
 * Folder | Project choice (the app's shared SegmentedChoice): Folder is the finder project setup uses (plus one-tap recent folders), Project is the shared project switch sheet
 * (search, Pinned, Recent, All) over the registered projects, with the GitHub link of the chosen project beside it. It opens on Project when there are projects (or the
 * folder in the field is one), else on Folder, and reserves its height while the registry is unread so nothing jumps.
 *
 * The path the page SENDS is always the one the visible mode shows: each mode remembers its own last pick and gets it
 * back when the person returns to it, and under Project a folder that is no registered project is cleared (so Create
 * waits for a choice) rather than sent beside a trigger that says "Choose a project".
 *
 * It only proposes a folder through the slot's `onPick`; the page's own start (and the daemon's fence) decides.
 */
import { useAppHook } from '@ferretry/app';
import { SegmentedChoice, type SegmentedChoiceOption } from '@ferretry/app/ui';
import { isNewFerretProjectSlotProps } from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { isProjectsConnectAccount, type ProjectInfo, PROJECTS_CONNECT_ACCOUNT_HOOK } from '../../contract/index.ts';
import { isArchived } from '../features/archive/archive-model.ts';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import type { ProjectsClient } from '../lib/client.ts';
import type { ProjectsStore } from '../lib/projects-store.ts';
import { projectsStoreFor } from './context.ts';
import { WhereFolder } from './new-ferret-where-folder.tsx';
import { WhereProject } from './new-ferret-where-project.tsx';

type Kind = 'folder' | 'project';

const CHOICES: readonly SegmentedChoiceOption<Kind>[] = [
  { value: 'project', label: 'Project' },
  { value: 'folder', label: 'Folder' },
];

/** What to show before the person chooses: the project a folder already is, else a folder, else Project if any exist. */
const defaultKind = (value: string, projects: readonly ProjectInfo[]): Kind => {
  if (value !== '') return projects.some(project => project.path === value) ? 'project' : 'folder';
  return projects.length > 0 ? 'project' : 'folder';
};

function NewFerretWhere({
  client,
  store,
  daemon,
  id,
  value,
  recent,
  onPick,
  onSettled,
}: {
  readonly client: ProjectsClient;
  readonly store: ProjectsStore;
  readonly daemon: string;
  readonly id: string;
  readonly value: string;
  readonly recent: readonly string[];
  readonly onPick: (folder: string) => void;
  readonly onSettled: (() => void) | undefined;
}) {
  const { projects, status } = useProjectsSlice(store);
  // Git accounts' own "Connect a GitHub account" card, the one the create flow mounts; absent when that plugin is off.
  const provided = useAppHook(daemon, PROJECTS_CONNECT_ACCOUNT_HOOK);
  const connectAccount = isProjectsConnectAccount(provided) ? provided : undefined;
  const [chosen, setChosen] = useState<Kind | null>(null);
  const unread = projects === null && (status === 'idle' || status === 'loading');
  // An archived project takes no new ferret, so it is not offered here (its folder is then just a folder).
  const known = (projects ?? []).filter(project => !isArchived(project));
  // The registry's first read is what the default view is chosen from; the page waits for this before it draws anything.
  const told = useRef(onSettled);
  told.current = onSettled;
  useEffect(() => {
    if (!unread) told.current?.();
  }, [unread]);
  const kind = chosen ?? defaultKind(value, known);
  const isProject = (path: string): boolean => known.some(project => project.path === path);
  // What each mode showed when the person last left it, so coming back restores it.
  const last = useRef<Record<Kind, string>>({ folder: '', project: '' });
  const choose = (next: Kind): void => {
    if (next === kind) return;
    if (value !== '') last.current[kind] = value;
    setChosen(next);
    if (next === 'project') {
      if (!isProject(value)) onPick(isProject(last.current.project) ? last.current.project : '');
    } else if (last.current.folder !== '' && last.current.folder !== value) onPick(last.current.folder);
  };
  // Under Project the field only ever holds a registered project's folder: anything else (a Recent folder, a
  // conversation's folder arriving later) would be sent beside a trigger that says "Choose a project".
  useEffect(() => {
    if (!unread && kind === 'project' && value !== '' && !isProject(value)) onPick('');
  });
  return (
    <div className="grid gap-2" data-new-ferret-where="">
      {unread ? (
        // The choice is drawn only once the registry has been read: its default depends on it, and a toggle shown on
        // Folder that then flips to Project is worse than a short wait. An unseen, unreachable copy of it holds its place.
        <>
          <div aria-hidden="true" className="invisible" inert>
            <SegmentedChoice label="Where it works" onChange={choose} options={CHOICES} value="project" />
          </div>
          <div
            className="kt-input flex h-14 min-h-[44px] items-center border-transparent bg-transparent text-muted"
            data-new-ferret-where-reading=""
            role="status"
          >
            Reading your projects…
          </div>
        </>
      ) : (
        <SegmentedChoice
          data-new-ferret-where-switch=""
          label="Where it works"
          onChange={choose}
          options={CHOICES}
          value={kind}
        />
      )}
      {unread ? null : kind === 'folder' ? (
        <WhereFolder client={client} id={id} onPick={onPick} recent={recent} value={value} />
      ) : (
        <WhereProject
          client={client}
          connectAccount={connectAccount}
          daemon={daemon}
          id={id}
          onPick={onPick}
          projects={known}
          store={store}
          value={value}
        />
      )}
    </div>
  );
}

/** The panel, built once per daemon client over the registry store the hub and the project page share. */
export const createNewFerretProjectsPanel = (client: ProjectsClient): AppComponent<PanelProps> => {
  const store = projectsStoreFor(client);
  return function NewFerretProjectsPanel(props: PanelProps) {
    return isNewFerretProjectSlotProps(props) ? (
      <NewFerretWhere
        client={client}
        daemon={props.daemon}
        id={props.id}
        onPick={props.onPick}
        onSettled={props.onSettled}
        recent={props.recent}
        store={store}
        value={props.value}
      />
    ) : null;
  };
};
