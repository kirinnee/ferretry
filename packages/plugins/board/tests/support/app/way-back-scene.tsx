/**
 * The scene of "a card's way back": the REAL screens, panels and references of this half over a scripted daemon, under the shell's real
 * router, on the pages a card is opened from. Any address under `/d/<machine>/` draws its page, so a cold link and a reload are real ones:
 *
 *   projects/:project        the project's Board tab
 *   ferrets/:ferret/chat     the ferret's Tasks beside its chat
 *   topic/:topic             the tasks of a topic
 *   talk                     a text that names a card
 *   board/:project?  task/:id  card/:id   the plugin's own screens
 */
import { useRouter } from '@ferretry/app';
import { RouterProvider, WithViewPlace } from '@ferretry/app/testing/router';
import type { PanelProps, PluginClient, RendererProps, ScreenProps } from '@ferretry/kernel/manifest';
import type { ComponentProps, FunctionComponent, ReactNode } from 'react';
import type { TopicTask } from '../../../contract/index.ts';
import { projectHooks } from '../../../app/views/project-hooks.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { boardTask, COUNTS, PROJECT } from '../../unit/app/board-support.ts';

const FERRET = 'ferret-1';
const cards = ['F1', 'F2'].map(id =>
  boardTask(id, {
    title: id === 'F1' ? 'Paint the garden door' : 'Buy the paint',
    owner: FERRET,
    parent: id === 'F1' ? null : { id: 'F1' },
  }),
);
const topicTask: TopicTask = {
  id: 'F1',
  title: 'Paint the garden door',
  parent: null,
  lane: 'doing',
  stage: 'work',
  kind: 'make',
  owner: FERRET,
  assignee: null,
  open: true,
  waits: [],
  children: [],
};

interface Asked {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
}
const found = (query: Readonly<Record<string, string>>) =>
  cards.filter(
    card =>
      (query.lane === undefined || query.lane === card.laneId) &&
      (query.visibility !== 'private' || query.lane === undefined) &&
      (query.parent === undefined || query.parent === card.parent?.id),
  );
/** The scripted daemon: the reads a card and its openers make; everything else is refused, as a machine without the route would. */
const answer = (route: string, { params = {}, query = {} }: Asked): unknown => {
  switch (route) {
    case 'GET /v1/ferrets':
      return [{ id: FERRET, name: 'work-talk' }];
    case 'GET /v1/board/projects':
      return { projects: [{ id: PROJECT, name: 'Garden shed', path: '/work/garden-shed' }], current: null };
    case 'GET /v1/board/ids':
      return { ids: cards.map(card => card.id) };
    case 'GET /v1/board/counts':
      return { counts: COUNTS, lanes: {}, version: 1, quarantined: [] };
    case 'GET /v1/board/find':
      return query.since === undefined
        ? { v: 1, tasks: found(query), next: null, version: 1, category: null }
        : { v: 1, tasks: [], gone: [], reset: false, version: 1 };
    case 'GET /v1/board/tasks/:taskId':
      return { card: cards.find(card => card.id === params.taskId) };
    case 'GET /v1/board/topics/:ask':
      return {
        topic: { id: 'A7', title: 'The garden', state: 'open' },
        top: ['F1'],
        tasks: [topicTask],
        lanes: {},
        counts: { total: 1, open: 1, closed: 0 },
        todo: [],
        truncated: false,
      };
    default:
      throw Object.assign(new Error(`the scene answers no ${route}`), { status: 404 });
  }
};
const client = {
  call: async (route: string, asked: Asked = {}) => answer(route, asked),
  subscribe: () => () => undefined,
} as unknown as PluginClient;

const surfaces = createSurfaces(client);
const ProjectBoard = projectHooks(boardRuntimeOf(client)).board.panel;
const Tasks = surfaces.panels['cards-of-ferret'] as FunctionComponent<PanelProps>;
const TopicTasks = surfaces.panels['topic-tasks'] as FunctionComponent<PanelProps>;
const Reference = surfaces.renderers['reference:&'] as FunctionComponent<RendererProps>;

const PAGES: Readonly<Record<string, (params: Readonly<Record<string, string>>) => ReactNode>> = {
  project: ({ project = '' }) => <ProjectBoard daemon="garden" project={project} />,
  chat: ({ ferret = '' }) => <Tasks subject={ferret} />,
  topic: ({ topic = '' }) => <TopicTasks subject={topic} />,
  talk: () => (
    <p>
      The door is <Reference value="&F1" />.
    </p>
  ),
};
const screen = (plugin: string, id: string, path: string) => ({ plugin, id, path, label: id });
const SCREENS: ComponentProps<typeof RouterProvider>['screens'] = [
  screen('scene', 'project', 'projects/:project'),
  screen('scene', 'chat', 'ferrets/:ferret/chat'),
  screen('scene', 'topic', 'topic/:topic'),
  screen('scene', 'talk', 'talk'),
  screen('board', 'board', 'board/:project?'),
  screen('board', 'task', 'task/:id'),
  screen('board', 'card', 'card/:id'),
];

function Page(): ReactNode {
  const { route } = useRouter();
  if (route.kind !== 'screen') return <p data-scene-page="none">{route.kind}</p>;
  const { id } = route.screen;
  const Screen = (surfaces.screens as Readonly<Record<string, unknown>>)[id] as
    | FunctionComponent<ScreenProps>
    | undefined;
  return (
    <main data-scene-page={id}>
      {Screen === undefined ? PAGES[id]?.(route.params) : <Screen params={route.params} />}
    </main>
  );
}

const NO_DAEMONS = { daemons: [] };
const shell = {
  runtime: {
    surfaces: [],
    listedSurfaces: () => [],
    standing: () => ({ state: 'allowed' }),
    appHook: () => undefined,
    deviceSync: () => undefined,
    subscribe: () => () => undefined,
    daemons: { subscribe: () => () => undefined, snapshot: () => NO_DAEMONS },
  },
  plan: { panels: () => [], named: () => undefined },
} as unknown as ComponentProps<typeof RouterProvider>['shell'];

export const WayBackScene = (): ReactNode => (
  <RouterProvider screens={SCREENS} shell={shell}>
    <WithViewPlace place={{ daemon: 'garden', machine: 'Garden' } as never}>
      <Page />
    </WithViewPlace>
  </RouterProvider>
);
