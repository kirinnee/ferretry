import { useRouter } from '@ferretry/app';
import type { AppComponent, ScreenProps } from '@ferretry/kernel/manifest';
import type { PullsClient } from '../../lib/client.ts';
import { PullsList } from './pulls-list.tsx';
import { ProjectChecksSource, ProjectPrCountSource, ProjectRuns } from './project-ci.tsx';
import { OverviewLatest, OverviewOpenPulls, OverviewRepositories } from '../overview/overview-parts.tsx';
import { ProjectPhoneNews } from './phone-news.tsx';
import { ProjectIssues, ProjectReleases } from './project-parts.tsx';
import { ProjectPulls, type ProjectPullsProps } from './project-section.tsx';

/** The `pulls` screen: `pulls`. A daemon-less address is said so, never read. */
export const createPullsScreen = (client: PullsClient): AppComponent<ScreenProps> =>
  function PullsScreen() {
    const { route, navigate } = useRouter();
    const daemon = route.kind === 'screen' ? route.daemon : undefined;
    if (daemon === undefined)
      return (
        <p className="kt-panel m-panel p-panel" role="status">
          Open a paired daemon to see its pull requests.
        </p>
      );
    // The project (`?project=<id>`) and the filter (`?filter=`) are read from the address by the list itself, on every draw.
    return <PullsList client={client} daemon={daemon} onNavigate={navigate} />;
  };

/**
 * The project page's section, in the shell: it takes the router from the shell. It lives with the screen's module so the
 * app half has ONE dynamic import and the build sees one file.
 */
export function ProjectPullsInShell(props: Omit<ProjectPullsProps, 'onNavigate'>) {
  const { navigate } = useRouter();
  return <ProjectPulls {...props} onNavigate={navigate} />;
}

/** The Runs tab, in the shell: takes the router from it. */
export function ProjectRunsInShell(props: Omit<Parameters<typeof ProjectRuns>[0], 'onNavigate'>) {
  const { navigate } = useRouter();
  return <ProjectRuns {...props} onNavigate={navigate} />;
}

/** The strip's red-checks source, in the shell (it needs no router: the strip navigates). */
export const ProjectChecksSourceInShell = ProjectChecksSource;

/** The Issues and Releases tabs, in the shell: take the router from it. */
export function ProjectIssuesInShell(props: Omit<Parameters<typeof ProjectIssues>[0], 'onNavigate'>) {
  const { navigate } = useRouter();
  return <ProjectIssues {...props} onNavigate={navigate} />;
}

export function ProjectReleasesInShell(props: Omit<Parameters<typeof ProjectReleases>[0], 'onNavigate'>) {
  const { navigate } = useRouter();
  return <ProjectReleases {...props} onNavigate={navigate} />;
}

/** The body of Settings' "News on your phone" card. */
export const ProjectPhoneNewsInShell = ProjectPhoneNews;
export const ProjectPrCountSourceInShell = ProjectPrCountSource;

/** The Overview's three parts: the caller (Projects, or the panel beside a chat) hands in its own `onNavigate`. */
export { OverviewLatest, OverviewOpenPulls, OverviewRepositories };
