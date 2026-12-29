import { useRouter } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { createElement, useCallback, useMemo, useRef, useState } from 'react';
import {
  type ProjectInfo,
  ProjectInfoSchema,
  type ProjectNeedReading,
  type ProjectsInsights,
} from '../../contract/index.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { activeProjectFerrets, projectFerrets } from '../lib/ferrets.ts';
import { projectPath, projectsPath } from '../lib/paths.ts';
import { ProjectGone } from '../features/archive/project-gone.tsx';
import { useFolderPresence } from '../features/move-folder/use-folder-present.ts';
import { useProjectSettings } from '../features/project-setup/use-project-settings.ts';
import { type FerretsPhase, FerretsTab } from '../features/project-page/ferrets-tab.tsx';
import { FilesTab } from '../features/project-page/files-tab.tsx';
import { EmptyProjectQuestion } from '../features/repository-pick/empty-project-question.tsx';
import { useUnfinishedCopies } from '../features/repository-pick/use-unfinished-copies.ts';
import { useOfferedTabs } from '../features/project-page/offered-tabs.ts';
import { SettingsTab } from '../features/project-page/settings-tab.tsx';
import { OverviewTab } from '../features/project-page/overview-tab.tsx';
import { PluginTab } from '../features/project-page/plugin-tab.tsx';
import { ProjectHeader } from '../features/project-page/project-header.tsx';
import { ProjectNotices } from '../features/project-page/project-notices.tsx';
import { ProjectGear, ProjectTabList, ProjectTabPanel } from '../features/project-page/project-tabs.tsx';
import { useFerretRoster } from '../features/project-page/roster-store.ts';
import { type ProjectTab, settingsCardHref, tabHref } from '../features/project-page/tabs-model.ts';
import { useTabOpensAtTop } from '../features/project-page/use-tab-opens-at-top.ts';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import { projectsStoreFor } from './context.ts';

function ProjectDetailView({
  client,
  daemon,
  project,
  projects,
  onNavigate,
  onBack,
  wait,
}: {
  /** The pauses of the copy follow and the list's search (a test hands its own; the program's is a real timer). */
  readonly wait?: (ms: number) => Promise<void>;
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** Every project on this daemon: a ferret belongs to the one that holds its folder, not only to the one rooted there. */
  readonly projects: readonly ProjectInfo[];
  readonly onNavigate: (to: string) => void;
  readonly onBack: (to: string) => void;
}) {
  /**
   * THREE READINGS OF THE FERRET LIST, NEVER TWO — the same rule the projects hub states for the registry, applied to
   * every panel on this screen rather than to one of them.
   *
   * `null` ferrets is "not read", and the page keeps it null until a read SUCCEEDS, so a failure with no rows is a
   * failed first read while a failure WITH rows is a stale list it deliberately preserved. Collapsing any of that to an
   * empty array is how "unknown" became the affirmative claims "this project has no ferret" and "nothing exposes a
   * board".
   */
  const offered = useOfferedTabs(daemon);
  const page = useRef<HTMLElement>(null);
  useTabOpensAtTop(page, offered.selected);
  // The roster is read when a tab that needs it opens (Ferrets, or Files for its link into a ferret), never for the others.
  const read = useFerretRoster(client, ['ferrets', 'files', 'overview'].includes(offered.selected));
  const reading: FerretsPhase =
    read.ferrets === null ? (read.failure === null ? 'unread' : 'failed') : read.failure === null ? 'ready' : 'stale';
  const set = useMemo(
    () => (read.ferrets === null ? [] : projectFerrets(project, projects, read.ferrets)),
    [project, projects, read],
  );
  const active = useMemo(() => activeProjectFerrets(set), [set]);
  // The project's settings file: whether its setup was finished (the banner) and the runtime a start begins with. Read
  // once; closing the steps reads it again, so the banner goes as soon as the setup is done.
  const settings = useProjectSettings(client, project.id);
  // Read here, once, for the notice that offers the move AND the header's Start (which has no folder to start in while it is missing).
  const folder = useFolderPresence(client, project.id, project.path);
  const runtime = settings.reading.phase === 'ready' ? settings.reading.settings.defaults?.runtime : undefined;
  // A saved link or a clone changes the project record, so the registry is read again and the list re-renders from the daemon's word.
  const onAccountsSaved = (): void => {
    void projectsStoreFor(client)
      .refresh()
      .catch(() => {});
  };
  // The daemon's copy jobs for this project, asked once on every load; the question's block lives on while any is not yet here.
  const unfinished = useUnfinishedCopies(client, project.id);
  const [copying, setCopying] = useState(false);
  // Once the copies the daemon held on load are all here, the block has done its work.
  const [resumedDone, setResumedDone] = useState(false);
  const wasWorking = useRef(false);
  // A press was made on this visit (of this project): the block, with its rows, stays until the page is left.
  const [pressedFor, setPressedFor] = useState<string | null>(null);
  const noRepository = (project.repos ?? []).length === 0 && (project.extraRepos ?? []).length === 0;
  // The question "Which repositories belong here?" is the same unfinished setup the banner names: one card for one thing.
  const asking =
    offered.selected !== 'settings' &&
    (noRepository || copying || pressedFor === project.id || (unfinished !== null && !resumedDone));
  const [prCount, setPrCount] = useState<{ readonly count: number; readonly more: boolean } | undefined>(undefined);
  const reportPrCount = useCallback((next: ProjectNeedReading) => {
    const told = next.state === 'ready' ? next.need : next.state === 'failed' ? next.last : undefined;
    if (told !== undefined) setPrCount({ count: told.count, more: told.more === true });
  }, []);
  const select = (tab: ProjectTab): void => onNavigate(tabHref(projectPath(daemon, project.id), tab));
  const panel = (provided: ProjectsInsights | undefined) =>
    provided === undefined ? null : <PluginTab provided={provided} project={project.id} daemon={daemon} />;
  return (
    <main
      className="grid h-full min-h-0 content-start gap-sm overflow-y-auto p-0 pb-3 md:p-panel"
      data-project-detail={project.id}
      ref={page}
    >
      <ProjectHeader
        client={client}
        daemon={daemon}
        project={project}
        runtime={runtime}
        boardOffered={offered.boardOffered}
        folder={folder.presence}
        onCheckFolderAgain={folder.reload}
        onNavigate={onNavigate}
        onBack={onBack}
        tabs={
          <ProjectTabList
            tabs={offered.tabs}
            selected={offered.selected}
            prCount={prCount?.count}
            prCountMore={prCount?.more}
            onSelect={select}
          />
        }
        gear={<ProjectGear selected={offered.selected} onSelect={select} />}
      />
      {offered.prCount === undefined
        ? null
        : createElement(offered.prCount.source as never, {
            key: 'pr-count',
            project: project.id,
            daemon,
            report: reportPrCount,
          })}
      {/* The notices and the question keep the same 16 px from the screen edge as the tabs and the head (nothing when empty). */}
      <div className="grid min-w-0 gap-sm px-[16px] empty:hidden md:px-0" data-project-above="">
        <ProjectNotices
          client={client}
          daemon={daemon}
          project={project}
          settings={settings}
          folder={folder}
          questionShown={asking}
          onChanged={onAccountsSaved}
          onNavigate={onNavigate}
        />
        {/* A project with no repository opens on the question; Settings holds the same list for every other project. */}
        {asking ? (
          <EmptyProjectQuestion
            key={`question-${project.id}`}
            client={client}
            daemon={daemon}
            project={project}
            wait={wait}
            onChanged={onAccountsSaved}
            onWorking={working => {
              setCopying(working);
              if (working) {
                wasWorking.current = true;
                setPressedFor(project.id);
              } else if (wasWorking.current && unfinished !== null) setResumedDone(true);
            }}
            onPasteLink={() => onNavigate(settingsCardHref(projectPath(daemon, project.id), 'repositories'))}
            resume={unfinished}
          />
        ) : null}
      </div>
      <ProjectTabPanel selected={offered.selected}>
        {offered.selected === 'overview' && (
          <OverviewTab daemon={daemon} project={project} phase={reading} active={active} onNavigate={onNavigate} />
        )}
        {offered.selected === 'board' && panel(offered.board)}
        {offered.selected === 'prs' && panel(offered.prs)}
        {offered.selected === 'ferrets' && (
          <FerretsTab
            client={client}
            daemon={daemon}
            project={project}
            phase={reading}
            failure={read.failure}
            active={active}
            onNavigate={onNavigate}
          />
        )}
        {offered.selected === 'files' && (
          <FilesTab
            client={client}
            daemon={daemon}
            project={project}
            ferrets={reading === 'ready' || reading === 'stale' ? set : []}
            onNavigate={onNavigate}
          />
        )}
        {offered.selected === 'ci' && panel(offered.ci)}
        {offered.selected === 'issues' && panel(offered.issues)}
        {offered.selected === 'releases' && panel(offered.releases)}
        {offered.selected === 'settings' && (
          <SettingsTab
            client={client}
            daemon={daemon}
            project={project}
            boardOffered={offered.boardOffered}
            phoneNews={offered.phoneNews}
            onAccountsSaved={onAccountsSaved}
            onNavigate={onNavigate}
          />
        )}
      </ProjectTabPanel>
    </main>
  );
}

/** Route-bound detail screen. It fences every read and write to its explicit daemon connection (the client). */
export function ProjectDetailPage({
  client,
  daemon,
  projectId,
  wait,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly projectId: string;
  /** Only a test hands one: the pauses of the repository copy (the program's is a real timer). */
  readonly wait?: (ms: number) => Promise<void>;
}) {
  const store = projectsStoreFor(client);
  const { navigate, back } = useRouter();
  const projects = useProjectsSlice(store);
  // THE SAME RECORD IS THE SAME OBJECT, by its content: the registry is read again with new objects, and this page is drawn again for
  // many reasons. A new object each time told every repository of the page that its project had changed: a hundred worktree lists were
  // thrown away half read and asked for again.
  const record = JSON.stringify(projects.projects?.find(project => project.id === projectId));
  const project = useMemo(
    () => (record === undefined ? undefined : ProjectInfoSchema.safeParse(JSON.parse(record)).data),
    [record],
  );

  if (projects.projects === null) {
    if (projects.status === 'error')
      return (
        <section className="kt-panel m-panel p-panel" role="alert">
          Could not read this daemon’s project registry: {projects.error}
        </section>
      );
    return <Loading kind="page" label="Loading this daemon’s project registry…" />;
  }
  if (project === undefined)
    return <ProjectGone client={client} projectId={projectId} onOpenProjects={() => navigate(projectsPath(daemon))} />;

  return (
    // Keyed by daemon and project: a same-daemon switch reuses this tree, and nothing of the last project (a notice's worktree
    // paths, a tab's rows, an open editor) may follow the person to the next.
    <ProjectDetailView
      key={`${daemon}/${project.id}`}
      client={client}
      daemon={daemon}
      project={project}
      projects={projects.projects}
      onNavigate={navigate}
      onBack={back}
      wait={wait}
    />
  );
}
