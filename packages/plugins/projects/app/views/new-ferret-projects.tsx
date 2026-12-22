/**
 * "WORKS IN" ON THE NEW FERRET PAGE: the panel Projects puts in Ferrets' `ferrets.new-ferret-project` slot. One picker drawn like
 * the Runtime, Model and Mode pickers beside it, in one of two ways: Project (the shared project switch sheet: search, Pinned,
 * Recent, All, over the registered projects) or Folder (a dialog holding recent folders and the finder project setup uses). A
 * quiet link under the picker says the other way ("Use a folder" / "Use a project"), and under a project's picker the GitHub
 * link of the chosen project. It opens on Project when there are projects (or the folder in the field is one), else on Folder,
 * and draws nothing of the picker until the registry has been read, so it never flips from one to the other.
 *
 * The path the page SENDS is always the one the visible way shows: each way remembers its own last pick and gets it back when the
 * person returns to it, and under Project a folder that is no registered project is cleared (so Start waits for a choice)
 * rather than sent beside a picker that says "Choose a project".
 *
 * Under Project and while the person has said nothing, the field is FILLED once with the registered project a ferret last worked
 * in, else the only project — but only when that project's folder is really there (one folder-present read, never a second
 * project's). A gone folder, a refused or failed read leaves the field empty and silent, and an answer that arrives after the
 * person touched the field is dropped.
 *
 * It only proposes a folder through the slot's `onPick`; the page's own start (and the daemon's fence) decides.
 */
import { useAppHook } from '@ferretry/app';
import { isNewFerretProjectSlotProps } from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { isProjectsConnectAccount, type ProjectInfo, PROJECTS_CONNECT_ACCOUNT_HOOK } from '../../contract/index.ts';
import { isArchived } from '../features/archive/archive-model.ts';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import type { ProjectsClient } from '../lib/client.ts';
import type { ProjectsStore } from '../lib/projects-store.ts';
import { readFolderStatus } from '../lib/projects-api.ts';
import { projectsStoreFor } from './context.ts';
import { WHERE_LINK } from './new-ferret-where-control.tsx';
import { WhereFolder } from './new-ferret-where-folder.tsx';
import { WhereProject } from './new-ferret-where-project.tsx';

type Kind = 'folder' | 'project';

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
  const [touched, setTouched] = useState(false);
  // What the late folder-present answer is judged against: the field as it is NOW, not as it was when the read began.
  const latest = useRef({ value, touched, onPick });
  latest.current = { value, touched, onPick };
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
    setTouched(true);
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
  // The likely answer, put in the field: the project a ferret last worked in, else the only one there is. Asked once, while the
  // person has said nothing here, and never under Folder: a guess is worth making only among projects the owner registered.
  const likelyPath = recent.find(isProject) ?? (known.length === 1 ? known[0]?.path : undefined);
  const likely = known.find(project => project.path === likelyPath);
  const askable = !unread && !touched && kind === 'project' && value === '' ? likely : undefined;
  const askedId = askable?.id;
  const askedPath = askable?.path;
  useEffect(() => {
    if (askedId === undefined || askedPath === undefined) return undefined;
    let live = true;
    readFolderStatus(client, askedId).then(
      status => {
        const { value: field, touched: said, onPick: put } = latest.current;
        if (live && status.present && field === '' && !said) put(askedPath);
      },
      // No folder answer is no error on a page nobody touched: the field stays empty and the person picks.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [askedId, askedPath, client]);
  // One quiet line under the picker, in both ways: the other way to say where, then the project's GitHub link.
  const other = (
    <button
      className={WHERE_LINK}
      data-new-ferret-where-switch={kind}
      onClick={() => choose(kind === 'project' ? 'folder' : 'project')}
      type="button"
    >
      {kind === 'project' ? 'Use a folder' : 'Use a project'}
    </button>
  );
  return (
    <div data-new-ferret-where="">
      {unread ? (
        // The picker is drawn only once the registry has been read: its default depends on it, and a picker shown on
        // Folder that then flips to Project is worse than a short wait.
        <div
          className="kt-input flex items-center border-transparent bg-transparent text-muted"
          data-new-ferret-where-reading=""
          role="status"
        >
          Reading your projects…
        </div>
      ) : kind === 'folder' ? (
        <WhereFolder client={client} id={id} onPick={onPick} other={other} recent={recent} value={value} />
      ) : (
        <WhereProject
          client={client}
          connectAccount={connectAccount}
          daemon={daemon}
          id={id}
          onPick={onPick}
          other={other}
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
