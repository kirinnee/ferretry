import { FERRETS_LIST_SCOPE_HOOK, type FerretsListScope } from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps, ScreenProps } from '@ferretry/kernel/manifest';
import { daemonHomeHref, forSubject, daemonOfClient, deviceControls, provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { projectsCommands } from './command-bar.ts';
import type { ProjectsClient } from './lib/client.ts';
import { lazyComponent } from './lazy.ts';
import { createListScope, ferretListRoutes } from './lib/list-scope.ts';
import { readManagedCheckouts } from './features/worktrees/worktrees-api.ts';
import { browserScopeNavigation } from './lib/project-scope.ts';
import { projectReferenceProof } from './lib/project-reference-proof.ts';
import { workProjectHandlesList, workProjectNamesList } from './lib/work-project-names.ts';
import { projectsStoreFor } from './views/context.ts';
import { projectNavShortcuts } from './features/project-switch/nav-shortcuts.ts';

/** Conversation's hook (`CONVERSATION_WORK_PROJECT_NAMES_HOOK`), given by name: the name and the shape are the whole agreement. */
const WORK_PROJECT_NAMES_HOOK = 'conversation.work-project-names';
/** `CONVERSATION_WORK_PROJECT_HANDLES_HOOK`, by name: a `+handle` in the work search, resolved to the project's id. */
const WORK_PROJECT_HANDLES_HOOK = 'conversation.work-project-handles';
/** Conversation's reference-proof hook for `+handle` (`CONVERSATION_REFERENCE_PROOF_PROJECT_HOOK`), given by name like the one above. */
const PROJECT_REFERENCE_PROOF_HOOK = 'conversation.reference-proof.project';

const listScopes = new WeakMap<object, FerretsListScope>();

/** One machine's list scope, made once per client over this device's controls and the browser's own history. */
const listScopeOf = (client: ProjectsClient): FerretsListScope => {
  const known = listScopes.get(client);
  if (known !== undefined) return known;
  const controls = deviceControls();
  const made = createListScope({
    daemonId: daemonOfClient(client) ?? 'this-daemon',
    store: projectsStoreFor(client),
    controls: {
      projectScope: id => controls.controls(id).projectScope,
      setProjectScope: (id, scope) => void controls.setControls(id, { projectScope: scope }),
      subscribe: controls.subscribe,
    },
    routes: ferretListRoutes(daemonHomeHref),
    navigation: browserScopeNavigation(),
    worktrees: () => readManagedCheckouts(client),
  });
  listScopes.set(client, made);
  return made;
};

/**
 * A view module (React), loaded on first use. The specifier is a Vite dynamic-import variable, which is also why the
 * type-checker, which has no React in this workspace yet, does not follow it into the views.
 */
const loadScreens = (): Promise<Record<string, unknown>> => import(`./views/${'screens'}.tsx`);

type ScreenFactory = (client: ProjectsClient) => AppComponent<ScreenProps>;

const screen = (
  factory: 'createProjectsScreen' | 'createProjectScreen' | 'createProjectSettingsScreen',
  client: ProjectsClient,
) => lazyComponent<ScreenProps>(async () => ((await loadScreens())[factory] as ScreenFactory)(client));

/** The registered-projects picker for New ferret: its module loads when that page first draws the slot. */
const loadPanels = (): Promise<Record<string, unknown>> => import(`./views/${'new-ferret-projects'}.tsx`);

const newFerretProjectsPanel = (client: ProjectsClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    ((await loadPanels()).createNewFerretProjectsPanel as (client: ProjectsClient) => AppComponent<PanelProps>)(client),
  );

/** The setup flow's last page ("Your first ferret"): its module loads when the flow first draws it. */
const firstFerretStepPanel = (client: ProjectsClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      ((await import(`./views/${'first-ferret-step'}.tsx`)) as Record<string, unknown>).createFirstFerretStep as (
        client: ProjectsClient,
      ) => AppComponent<PanelProps>
    )(client),
  );

/** The setup flow's "Connect GitHub" page, right after it: its module loads when the flow first draws it. */
const githubStepPanel = (client: ProjectsClient): AppComponent<PanelProps> =>
  lazyComponent<PanelProps>(async () =>
    (
      ((await import(`./views/${'github-step'}.tsx`)) as Record<string, unknown>).createGithubStep as (
        client: ProjectsClient,
      ) => AppComponent<PanelProps>
    )(client),
  );

/**
 * Projects' app half: the `projects` screen (the registry, the add form, the suggested folders) and the `project` screen (one
 * project's provenance, board switch, ferrets and files). The lane editor draws Board's data and is Board's.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      screens: {
        projects: screen('createProjectsScreen', client),
        project: screen('createProjectScreen', client),
        'project-settings': screen('createProjectSettingsScreen', client),
      },
      panels: {
        'new-ferret-projects': newFerretProjectsPanel(client),
        'onboarding-step': forSubject('projects.first-ferret', firstFerretStepPanel(client)),
        'github-step': forSubject('projects.github', githubStepPanel(client)),
      },
    }),
  }),
  {
    commands: projectsCommands,
    navShortcuts: ({ client, daemon }) => projectNavShortcuts(projectsStoreFor(client), daemon, client),
    // Conversation's work search names a card's project: the one list of project names, read once per daemon.
    hooks: {
      [WORK_PROJECT_NAMES_HOOK]: ({ client }) => workProjectNamesList(client),
      [WORK_PROJECT_HANDLES_HOOK]: ({ client }) => workProjectHandlesList(client),
      // `+handle` in a chat, an ask or a task: proved against the one list this half keeps per machine, on THIS machine only.
      [PROJECT_REFERENCE_PROOF_HOOK]: ({ client, daemon }) =>
        projectReferenceProof(projectsStoreFor(client), client, daemon),
      // Ferrets' list groups by registered project and can focus one folder (`ferrets.list-scope`): the registry and the
      // folder-mode machine are this half's, so this half answers it, once per client.
      [FERRETS_LIST_SCOPE_HOOK]: ({ client }) => listScopeOf(client),
    },
  },
);
