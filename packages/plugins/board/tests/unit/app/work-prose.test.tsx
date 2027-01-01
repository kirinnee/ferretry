import { afterEach, describe, expect, it } from 'bun:test';
import { provideToShell, type ReferenceProof, type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, type Mounted, mount, settleUntil, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';

import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactElement, ReactNode } from 'react';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { PointForm, taskProse } from '../../../app/views/prose.tsx';
import { Prose } from '../../../app/views/detail/board-detail-sections.tsx';
import { TaskReferences } from '../../../app/views/task-references.tsx';

/**
 * A TASK'S TEXT HAS NO RENDERER OF THE BOARD'S OWN: its brief, spec, clarifications and progress go through the one Work
 * prose view, so where Conversation may draw it the text is Durian hypermedia, and elsewhere the shell's Markdown. A `&F12`
 * links only where `TaskReferences` proved the task.
 */

const DAEMON = THIS_MACHINE;

const shell = (
  child: ReactNode,
  provided: boolean,
  daemon = 'd1',
  hook: (name: string) => unknown = () => undefined,
): ReactElement => {
  const manifest = {
    id: 'conversation',
    title: 'conversation',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
  };
  const app = provideToShell(implementApp(manifest as never, { build: () => ({}) }), {
    prose: ({ text, className }) => (
      <section className={className} data-mark="durian">
        {text}
      </section>
    ),
  });
  const surfaces = provided
    ? [{ id: 'conversation', title: 'conversation', core: false, contract: 'h', consumes: [], manifest, app }]
    : [];
  const runtime = {
    surfaces,
    standing: () => ({ state: 'allowed' }),
    subscribe: () => () => undefined,
    appHook: (_daemon: string, name: string) => hook(name),
  };
  return (
    <ShellContext.Provider value={{ runtime, plan: { panels: () => [], named: () => undefined } } as never}>
      <WithViewPlace place={{ daemon, machine: 'Durian' } as never}>{child}</WithViewPlace>
    </ShellContext.Provider>
  );
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const show = async (element: ReactElement): Promise<HTMLElement> => {
  view = await mount(element);
  return view.container;
};

const storeKnowing = (ids: readonly string[]): DaemonBoardStore => {
  const state = { ids: new Set(ids) };
  return {
    watchIds: () => undefined,
    subscribe: () => () => undefined,
    idsState: () => state,
  } as unknown as DaemonBoardStore;
};

describe('the board draws a task’s text with the one Work prose view', () => {
  it('draws Durian hypermedia where Conversation provides it, whatever the section', async () => {
    const root = await show(
      shell(
        <>
          {taskProse('the **summary**', 'ferret')}
          <PointForm by="ferret" text="- point" />
          <Prose by="ferret" text="the brief" />
        </>,
        true,
      ),
    );
    expect([...root.querySelectorAll('section[data-mark="durian"]')].map(item => item.textContent)).toEqual([
      'the **summary**',
      '- point',
      'the brief',
    ]);
    expect(root.querySelector('.fy-seg')).not.toBeNull();
  });

  it('draws the shell’s Markdown where Conversation does not, with lists, code and bold', async () => {
    const root = await show(shell(taskProse('**bold** and `code`\n\n- one\n- two', 'ferret'), false));
    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('code')?.textContent).toBe('code');
    expect([...root.querySelectorAll('li')].map(item => item.textContent)).toEqual(['one', 'two']);
  });
});

describe('TaskReferences', () => {
  it('links a task this machine holds, opens it in the Board, and leaves any other reference as text', async () => {
    const opened: string[] = [];
    const root = await show(
      shell(
        <TaskReferences connection={DAEMON} onNavigate={to => opened.push(to)} store={storeKnowing(['F12'])}>
          {taskProse('See &F12 and &F99', 'ferret')}
        </TaskReferences>,
        false,
      ),
    );
    const links = [...root.querySelectorAll('a[data-fy-reference]')];
    expect(links.map(link => link.textContent)).toEqual(['&F12']);
    // A real address on the machine this is drawn for, so a new tab or a middle click opens the task itself.
    expect(links[0]?.getAttribute('href')).toBe('/d/d1/task/F12');
    await interact(() => (links[0] as HTMLElement).click());
    expect(opened).toEqual(['/d/d1/task/F12']);
  });

  it('gives a proved task link the address of the machine it is drawn for, whatever the address bar says', async () => {
    const root = await show(
      shell(
        <TaskReferences connection={DAEMON} onNavigate={() => undefined} store={storeKnowing(['F4'])}>
          {taskProse('See &F4', 'ferret')}
        </TaskReferences>,
        false,
        'other machine',
      ),
    );
    expect(root.querySelector('a[data-fy-reference]')?.getAttribute('href')).toBe('/d/other%20machine/task/F4');
  });
});

/** The chat of xena, as it stands around a task opened beside it: every file and every terminal is hers. */
const XENAS = {
  resolveFilePaths: async (paths: readonly string[]) => new Map(paths.map(path => [path, path])),
  onCodeReferenceOpen: () => undefined,
  surfaceReferenceResolver: ({ key }: { readonly key: string }) => ({
    state: 'open',
    daemonId: 'd1',
    sessionId: 'f-xena',
    surface: 'terminal',
    key,
  }),
  onSurfaceOpen: () => undefined,
} as unknown as ReferenceSurface;

/** The terminals as their owner proves them: `dev` is yara's. */
const terminalsOf = (opened: unknown[]): ReferenceProof => ({
  scope: 'ferret',
  subscribe: () => () => undefined,
  watch: () => () => undefined,
  prove: (key, { ferret }) => (key === 'dev' && ferret === 'f-yara' ? { key, state: 'open' } : undefined),
  open: (key, { ferret }) => void opened.push([ferret, key]),
});

describe('TaskReferences beside the chat of another ferret', () => {
  const linksOf = async (ferret: string | undefined, opened: unknown[] = []) => {
    const terminals = terminalsOf(opened);
    const root = await show(
      shell(
        <ReferenceSurfaceProvider surface={XENAS}>
          <TaskReferences connection={DAEMON} ferret={ferret} onNavigate={() => undefined} store={storeKnowing([])}>
            {taskProse('see @src/boats.ts in %terminal:dev and %terminal:shop', 'ferret')}
          </TaskReferences>
        </ReferenceSurfaceProvider>,
        false,
        'd1',
        name => (name === 'conversation.reference-proof.terminal' ? terminals : undefined),
      ),
    );
    await flush();
    return [...root.querySelectorAll<HTMLElement>('a[data-fy-reference]')];
  };

  it('proves a terminal at the ferret of the task, and none of the chat around it', async () => {
    const opened: unknown[] = [];
    const links = await linksOf('f-yara', opened);
    expect(links.map(link => link.textContent)).toEqual(['%terminal:dev']);
    await interact(() => links[0]?.click());
    expect(opened).toEqual([['f-yara', 'dev']]);
  });

  it('of a task that no ferret works on, proves neither a file nor a terminal', async () => {
    expect(await linksOf(undefined)).toEqual([]);
  });
});

/** A project list as a proof: `ferretry` is live and `shelved` is archived. */
const PROJECTS: ReferenceProof = {
  scope: 'machine',
  subscribe: () => () => undefined,
  watch: () => () => undefined,
  prove: key =>
    key.toLowerCase() === 'ferretry'
      ? { key: 'ferretry', state: 'open' }
      : key.toLowerCase() === 'shelved'
        ? { key: 'shelved', state: 'archived' }
        : undefined,
  href: key => `/d/d1/projects/id-${key.toLowerCase()}`,
};

describe('TaskReferences +project', () => {
  it('links a project this machine holds (an archived one saying so) and leaves an unknown handle as text', async () => {
    const root = await show(
      shell(
        <TaskReferences connection={DAEMON} onNavigate={() => undefined} store={storeKnowing([])}>
          {taskProse('Work for +ferretry, +shelved and +ghost; C++ stays', 'ferret')}
        </TaskReferences>,
        false,
        'd1',
        name => (name === 'conversation.reference-proof.project' ? PROJECTS : undefined),
      ),
    );
    const links = [...root.querySelectorAll('a[data-fy-reference]')];
    expect(links.map(link => link.textContent)).toEqual(['+ferretry', '+shelved']);
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/d/d1/projects/id-ferretry',
      '/d/d1/projects/id-shelved',
    ]);
    expect(links.map(link => link.hasAttribute('data-fy-reference-archived'))).toEqual([false, true]);
    expect(root.textContent).toContain('+ghost; C++ stays');
  });
});

describe('the task detail and the progress panel', () => {
  it('draw a task’s brief and its progress with the one Work prose view', async () => {
    const withText = boardTask('F1', {
      brief: 'The **brief**',
      progress: { now: 'Doing it', doneSoFar: '', next: 'See &F1' },
    });
    const store = new DaemonBoardStore(fakePort({ card: async () => ({ card: withText }) }), fakeEnvironment());
    view = await mount(
      shell(
        <BoardDetail
          machine={{ connection: laptop, name: 'Laptop' }}
          names={ferretNamer(new Map())}
          now={0}
          onClose={() => undefined}
          onNavigate={() => undefined}
          projectName={id => id}
          store={store}
          taskId="F1"
        />,
        true,
      ),
    );
    await flush();
    expect(view.container.querySelector('[data-section="brief"] section[data-mark="durian"]')?.textContent).toBe(
      'The **brief**',
    );
    await view.unmount();

    const client = {
      call: async () => ({ task: withText }),
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    const panel = createSurfaces(client).panels['card-progress'] as FunctionComponent<PanelProps>;
    view = await mount(
      shell(createElement(Suspense, { fallback: null }, createElement(panel, { subject: 'f1' } as PanelProps)), true),
    );
    await settleUntil(
      () => view?.container.querySelector('[data-card-progress]') !== null,
      () => `drew: ${view?.container.textContent ?? ''}`,
      interact,
    );
    expect(
      [...view.container.querySelectorAll('[data-progress-part] section[data-mark="durian"]')].map(
        item => item.textContent,
      ),
    ).toEqual(['Doing it', 'See &F1']);
  });

  it('prove a terminal in the progress at the ferret that works on the task, else at its owner', async () => {
    const terminals = terminalsOf([]);
    const linksFor = async (who: { readonly assignee: string | null; readonly owner: string }) => {
      const task = boardTask('F1', {
        ...who,
        progress: { now: 'Watching %terminal:dev', doneSoFar: '', next: '' },
      } as Parameters<typeof boardTask>[1]);
      const client = {
        call: async () => ({ task }),
        subscribe: () => () => undefined,
      } as unknown as PluginClient;
      const panel = createSurfaces(client).panels['card-progress'] as FunctionComponent<PanelProps>;
      await view?.unmount();
      view = await mount(
        shell(
          createElement(Suspense, { fallback: null }, createElement(panel, { subject: 'f1' } as PanelProps)),
          false,
          'd1',
          name => (name === 'conversation.reference-proof.terminal' ? terminals : undefined),
        ),
      );
      const root = view.container;
      await settleUntil(
        () => root.querySelector('[data-card-progress]') !== null,
        () => `drew: ${root.textContent ?? ''}`,
        interact,
      );
      await flush();
      return [...root.querySelectorAll('a[data-fy-reference]')].map(link => link.textContent);
    };
    expect(await linksFor({ assignee: 'f-yara', owner: 'f-xena' })).toEqual(['%terminal:dev']);
    expect(await linksFor({ assignee: null, owner: 'f-yara' })).toEqual(['%terminal:dev']);
    expect(await linksFor({ assignee: 'f-xena', owner: 'f-yara' })).toEqual([]);
  });
});
