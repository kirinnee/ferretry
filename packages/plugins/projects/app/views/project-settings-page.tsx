/**
 * THE ROUTE-BOUND SETTINGS SCREEN (B5-19 S11): finds the project in the registry the page already reads and hands it to the
 * settings. Same three answers as the project page: the registry unread, the project gone, or the project.
 */
import { useRouter } from '@ferretry/app';
import { Loading } from '@ferretry/app/ui';
import { ProjectInfoSchema } from '../../contract/index.ts';
import { ProjectSettings } from '../features/project-setup/settings-screen.tsx';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import type { ProjectsClient } from '../lib/client.ts';
import { projectsPath } from '../lib/paths.ts';
import { projectsStoreFor } from './context.ts';

export function ProjectSettingsPage({
  client,
  daemon,
  projectId,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly projectId: string;
}) {
  const { navigate } = useRouter();
  const projects = useProjectsSlice(projectsStoreFor(client));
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
  if (parsed?.success !== true)
    return (
      <main className="grid gap-panel p-panel" data-project-settings="missing">
        <section className="kt-panel grid gap-sm p-panel" role="status">
          <h1 className="m-0 font-display text-title font-bold">Project unavailable</h1>
          <p className="m-0 text-ui text-muted">This daemon no longer holds that project.</p>
          <button className="kt-btn w-fit" type="button" onClick={() => navigate(projectsPath(daemon))}>
            View registered projects
          </button>
        </section>
      </main>
    );
  return (
    <ProjectSettings
      key={`${daemon}/${projectId}`}
      client={client}
      daemon={daemon}
      project={parsed.data}
      onNavigate={navigate}
    />
  );
}
