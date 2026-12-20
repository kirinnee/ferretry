import { useRouter } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { useEffect, useMemo, useState } from 'react';
import { type ProjectInfo, ProjectInfoSchema, type ProjectsInsights } from '../../contract/index.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { reasonOf } from '../lib/client.ts';
import { activeProjectFerrets, type FerretRow, projectFerrets, readFerrets } from '../lib/ferrets.ts';
import { projectPath, projectsPath } from '../lib/paths.ts';
import { ProjectGone } from '../features/archive/project-gone.tsx';
import { useProjectSettings } from '../features/project-setup/use-project-settings.ts';
import { type FerretsPhase, FerretsTab } from '../features/project-page/ferrets-tab.tsx';
import { FilesTab } from '../features/project-page/files-tab.tsx';
import { MoreTab } from '../features/project-page/more-tab.tsx';
import { NeedsStrip } from '../features/project-page/needs-strip.tsx';
import { useOfferedTabs } from '../features/project-page/offered-tabs.ts';
import { PluginTab } from '../features/project-page/plugin-tab.tsx';
import { ProjectHeader } from '../features/project-page/project-header.tsx';
import { ProjectNotices } from '../features/project-page/project-notices.tsx';
import { ProjectTabs } from '../features/project-page/project-tabs.tsx';
import { tabHref } from '../features/project-page/tabs-model.ts';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import { projectsStoreFor } from './context.ts';

/** The ferrets list as the page reads it: not yet read, failed with nothing to show, stale, or ready. */
export interface FerretsReading {
  readonly ferrets: readonly FerretRow[] | null;
  readonly failure: string | null;
}

function ProjectDetailView({
  client,
  daemon,
  project,
  reading: read,
  onNavigate,
  onBack,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly reading: FerretsReading;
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
  const reading: FerretsPhase =
    read.ferrets === null ? (read.failure === null ? 'unread' : 'failed') : read.failure === null ? 'ready' : 'stale';
  const set = useMemo(() => (read.ferrets === null ? [] : projectFerrets(project.path, read.ferrets)), [project, read]);
  const active = useMemo(() => activeProjectFerrets(set), [set]);
  const offered = useOfferedTabs(daemon);
  // The project's settings file: whether its setup was finished (the banner) and the runtime a start begins with. Read
  // once; closing the steps reads it again, so the banner goes as soon as the setup is done.
  const settings = useProjectSettings(client, project.id);
  const runtime = settings.reading.phase === 'ready' ? settings.reading.settings.defaults?.runtime : undefined;
  // A saved link or a clone changes the project record, so the registry is read again and the list re-renders from the daemon's word.
  const onAccountsSaved = (): void => {
    void projectsStoreFor(client)
      .refresh()
      .catch(() => {});
  };
  const panel = (provided: ProjectsInsights | undefined) =>
    provided === undefined ? null : <PluginTab provided={provided} project={project.id} daemon={daemon} />;
  return (
    <main
      className="grid h-full min-h-0 content-start gap-panel overflow-y-auto p-panel"
      data-project-detail={project.id}
    >
      <ProjectHeader
        client={client}
        daemon={daemon}
        project={project}
        runtime={runtime}
        onNavigate={onNavigate}
        onBack={onBack}
      />
      <ProjectNotices
        client={client}
        daemon={daemon}
        project={project}
        settings={settings}
        onChanged={onAccountsSaved}
        onNavigate={onNavigate}
      />
      <NeedsStrip key={project.id} daemon={daemon} project={project.id} onNavigate={onNavigate} />
      <ProjectTabs
        tabs={offered.tabs}
        selected={offered.selected}
        onSelect={tab => onNavigate(tabHref(projectPath(daemon, project.id), tab))}
      >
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
            ferret={reading === 'ready' || reading === 'stale' ? (set[0] ?? null) : null}
            onNavigate={onNavigate}
          />
        )}
        {offered.selected === 'runs' && panel(offered.runs)}
        {offered.selected === 'more' && (
          <MoreTab
            client={client}
            project={project}
            boardOffered={offered.boardOffered}
            onAccountsSaved={onAccountsSaved}
          />
        )}
      </ProjectTabs>
    </main>
  );
}

/** Route-bound detail screen. It fences every read and write to its explicit daemon connection (the client). */
export function ProjectDetailPage({
  client,
  daemon,
  projectId,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly projectId: string;
}) {
  const store = projectsStoreFor(client);
  const { navigate, back } = useRouter();
  const projects = useProjectsSlice(store);
  const [ferrets, setFerrets] = useState<FerretsReading>({ ferrets: null, failure: null });

  useEffect(() => {
    let current = true;
    void readFerrets(client)
      .then(rows => {
        if (current) setFerrets({ ferrets: rows, failure: null });
      })
      .catch((cause: unknown) => {
        // A failed read never blanks a good list.
        if (current) setFerrets(previous => ({ ferrets: previous.ferrets, failure: reasonOf(cause) }));
      });
    return () => {
      current = false;
    };
  }, [client]);

  if (projects.projects === null) {
    if (projects.status === 'error')
      return (
        <section className="kt-panel m-panel p-panel" role="alert">
          Could not read this daemon’s project registry: {projects.error}
        </section>
      );
    return <Loading kind="page" label="Loading this daemon’s project registry…" />;
  }
  const candidate = projects.projects.find(project => project.id === projectId);
  const parsed = candidate === undefined ? undefined : ProjectInfoSchema.safeParse(candidate);
  const project = parsed?.success ? parsed.data : undefined;
  if (project === undefined)
    return <ProjectGone client={client} projectId={projectId} onOpenProjects={() => navigate(projectsPath(daemon))} />;

  return (
    <ProjectDetailView
      client={client}
      daemon={daemon}
      project={project}
      reading={ferrets}
      onNavigate={navigate}
      onBack={back}
    />
  );
}
