import type { AppComponent, PanelProps, RendererProps, ScreenProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '@ferretry/app';
import { createElement } from 'react';
import { PULLS_OWN_PAGES_HOOK } from '../contract/index.ts';
import manifest from '../manifest.ts';
import type { PullsClient } from './lib/client.ts';
import { pullsCommands } from './command-bar.ts';
import { ferretPrFor } from './features/ferret-pr/ferret-pr-line.ts';
import { lazyComponent } from './lazy.ts';
import { forgetPullsOf } from './lib/forget.ts';
import { ownPagesFor } from './lib/own-pages.ts';
import { referenceProofHooks } from './reference-proof-hooks.ts';

/**
 * A view module (React), loaded on first use. The specifier is a Vite dynamic-import variable, which is also why the
 * type-checker, which has no React in this workspace yet, does not follow it into the views.
 */
const loadScreens = (): Promise<Record<string, unknown>> => import(`./features/pr-page/${'screen'}.tsx`);
const loadCiRun = (): Promise<Record<string, unknown>> => import(`./features/ci-run/${'screen'}.tsx`);
const loadList = (): Promise<Record<string, unknown>> => import(`./features/list/${'screen'}.tsx`);
const loadIssue = (): Promise<Record<string, unknown>> => import(`./features/issues/${'screen'}.tsx`);
const loadFerretPr = (): Promise<Record<string, unknown>> => import(`./features/ferret-pr/${'screen'}.tsx`);
const loadProjectSide = (): Promise<Record<string, unknown>> => import(`./features/project-side/${'screen'}.tsx`);
const loadMergeCard = (): Promise<Record<string, unknown>> => import(`./features/merge/${'screen'}.tsx`);

type ScreenFactory = (client: PullsClient) => AppComponent<ScreenProps>;

const screen = (factory: 'createPullScreen' | 'createPullCiScreen', client: PullsClient) =>
  lazyComponent<ScreenProps>(async () => ((await loadScreens())[factory] as ScreenFactory)(client));

const ciRunScreen = (client: PullsClient) =>
  lazyComponent<ScreenProps>(async () =>
    ((await loadCiRun()).createCiRunScreen as (client: PullsClient) => AppComponent<ScreenProps>)(client),
  );

const issueScreen = (client: PullsClient) =>
  lazyComponent<ScreenProps>(async () => ((await loadIssue()).createIssueScreen as ScreenFactory)(client));

const listScreen = (client: PullsClient) =>
  lazyComponent<ScreenProps>(async () =>
    ((await loadList()).createPullsScreen as (client: PullsClient) => AppComponent<ScreenProps>)(client),
  );

/** Projects' hook (`PROJECTS_INSIGHTS_HOOK`), given by name: the name and the shape are the whole agreement. */
const INSIGHTS_HOOK = 'projects.insights';

interface SectionProps {
  readonly project: string;
  readonly daemon: string;
}

/** The section Projects draws on a project's page: this project's PRs, over this machine's client. */
const projectSection = (client: PullsClient) => {
  const Section = lazyComponent<SectionProps>(async () => {
    const { ProjectPullsInShell } = (await loadList()) as {
      ProjectPullsInShell: AppComponent<SectionProps & { client: PullsClient }>;
    };
    return props => createElement(ProjectPullsInShell as never, { ...props, client });
  });
  return { title: 'PRs & CI', panel: (props: SectionProps) => createElement(Section as never, props) };
};

/** The CI tab and the strip's red-checks source on a project's page (Projects' hooks, given by name). */
const RUNS_HOOK = 'projects.runs';
const CHECKS_HOOK = 'projects.needs-checks';
const ISSUES_HOOK = 'projects.issues';
const RELEASES_HOOK = 'projects.releases';
const PHONE_NEWS_HOOK = 'projects.phone-news';
const PR_COUNT_HOOK = 'projects.pr-count';
const OVERVIEW_PARTS_HOOK = 'projects.overview-parts';
/** The line under a ferret on a project's Overview: its PR and checks (Projects' hook, given by name). */
const FERRET_PR_HOOK = 'projects.ferret-pr';

const projectRuns = (client: PullsClient) => {
  const Runs = lazyComponent<SectionProps>(async () => {
    const { ProjectRunsInShell } = (await loadList()) as {
      ProjectRunsInShell: AppComponent<SectionProps & { client: PullsClient }>;
    };
    return props => createElement(ProjectRunsInShell as never, { ...props, client });
  });
  return { title: 'CI', panel: (props: SectionProps) => createElement(Runs as never, props) };
};

const projectPart = (
  client: PullsClient,
  title: string,
  name: 'ProjectIssuesInShell' | 'ProjectReleasesInShell' | 'ProjectPhoneNewsInShell',
) => {
  const Part = lazyComponent<SectionProps>(async () => {
    const loaded = (await loadList()) as unknown as Record<
      string,
      AppComponent<SectionProps & { client: PullsClient }>
    >;
    const Shell = loaded[name] as AppComponent<SectionProps & { client: PullsClient }>;
    return props => createElement(Shell as never, { ...props, client });
  });
  return { title, panel: (props: SectionProps) => createElement(Part as never, props) };
};

const projectPrCount = (client: PullsClient) => {
  const Source = lazyComponent<SectionProps & { report: unknown }>(async () => {
    const { ProjectPrCountSourceInShell } = (await loadList()) as {
      ProjectPrCountSourceInShell: AppComponent<SectionProps & { client: PullsClient; report: unknown }>;
    };
    return props => createElement(ProjectPrCountSourceInShell as never, { ...props, client });
  });
  return { source: (props: SectionProps & { report: unknown }) => createElement(Source as never, props) };
};

/** The three parts of the Overview and of the panel beside a chat (Projects' hook, given by name). */
const overviewParts = (client: PullsClient) => {
  interface PartProps extends SectionProps {
    readonly layout: 'wide' | 'narrow';
    readonly onNavigate: (to: string) => void;
  }
  const part = (name: 'OverviewRepositories' | 'OverviewOpenPulls' | 'OverviewLatest') => {
    const Lazy = lazyComponent<PartProps>(async () => {
      const Shell = ((await loadList()) as Record<string, unknown>)[name] as AppComponent<
        PartProps & { client: PullsClient }
      >;
      return props => createElement(Shell as never, { ...props, client });
    });
    return (props: PartProps) => createElement(Lazy as never, props);
  };
  return {
    repositories: part('OverviewRepositories'),
    openPulls: part('OverviewOpenPulls'),
    latest: part('OverviewLatest'),
  };
};

const projectChecks = (client: PullsClient) => {
  const Source = lazyComponent<SectionProps & { report: unknown }>(async () => {
    const { ProjectChecksSourceInShell } = (await loadList()) as {
      ProjectChecksSourceInShell: AppComponent<SectionProps & { client: PullsClient; report: unknown }>;
    };
    return props => createElement(ProjectChecksSourceInShell as never, { ...props, client });
  });
  return { source: (props: SectionProps & { report: unknown }) => createElement(Source as never, props) };
};

/**
 * PRs & CI (app half): the `pulls` screen (E3: every project's open PRs and its watch switch), the `pull` screen (E4:
 * one PR's page), the `ci-run` screen (E9), and the PRs section on a project's own page (E3, through Projects' hook).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      screens: {
        pulls: listScreen(client),
        pull: screen('createPullScreen', client),
        'pull-ci': screen('createPullCiScreen', client),
        'ci-run': ciRunScreen(client),
        issue: issueScreen(client),
      },
      panels: {
        'ferret-pr': lazyComponent<PanelProps>(async () =>
          ((await loadFerretPr()).createPanel as (client: PullsClient) => AppComponent<PanelProps>)(client),
        ),
        'project-side': lazyComponent<PanelProps>(async () =>
          ((await loadProjectSide()).createPanel as (client: PullsClient) => AppComponent<PanelProps>)(client),
        ),
      },
      renderers: {
        'reference:%merge': lazyComponent<RendererProps>(async () =>
          ((await loadMergeCard()).createMergeCard as (client: PullsClient) => AppComponent<RendererProps>)(client),
        ),
      },
    }),
  }),
  {
    commands: pullsCommands,
    forget: forgetPullsOf,
    hooks: {
      ...referenceProofHooks,
      // Where a link to GitHub in anybody's words leads: our own page, for a repository of the project it stands in.
      [PULLS_OWN_PAGES_HOOK]: ownPagesFor,
      [INSIGHTS_HOOK]: ({ client }) => projectSection(client),
      [RUNS_HOOK]: ({ client }) => projectRuns(client),
      [CHECKS_HOOK]: ({ client }) => projectChecks(client),
      [OVERVIEW_PARTS_HOOK]: ({ client }) => overviewParts(client),
      [PR_COUNT_HOOK]: ({ client }) => projectPrCount(client),
      [FERRET_PR_HOOK]: ({ client }) => ferretPrFor(client),
      [ISSUES_HOOK]: ({ client }) => projectPart(client, 'Issues', 'ProjectIssuesInShell'),
      [RELEASES_HOOK]: ({ client }) => projectPart(client, 'Releases', 'ProjectReleasesInShell'),
      [PHONE_NEWS_HOOK]: ({ client }) => projectPart(client, 'News on your phone', 'ProjectPhoneNewsInShell'),
    },
  },
);
