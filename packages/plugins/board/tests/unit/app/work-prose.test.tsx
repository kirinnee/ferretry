import { afterEach, describe, expect, it } from 'bun:test';
import { provideToShell } from '@ferretry/app';
import { interact, type Mounted, mount, must, settleUntil, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, Suspense } from 'react';

import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactElement, ReactNode } from 'react';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laneSetFor, laptop } from './board-support.ts';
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

const shell = (child: ReactNode, provided: boolean, daemon = 'd1'): ReactElement => {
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
  const runtime = { surfaces, standing: () => ({ state: 'allowed' }), subscribe: () => () => undefined };
  return (
    <ShellContext.Provider value={{ runtime } as never}>
      <WithViewPlace place={{ daemon, machine: 'Durian' } as never}>{child}</WithViewPlace>
    </ShellContext.Provider>
  );
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  // What this device last read of a document never leaks from one test into the next.
  globalThis.localStorage?.removeItem('fy-work-last-read-v1');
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
          {taskProse('the **summary**')}
          <PointForm text="- point" />
          <Prose text="the brief" />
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
    const root = await show(shell(taskProse('**bold** and `code`\n\n- one\n- two'), false));
    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('code')?.textContent).toBe('code');
    expect([...root.querySelectorAll('li')].map(item => item.textContent)).toEqual(['one', 'two']);
  });

  it('says what changed since this device last read a spec, when it has a document key', async () => {
    const host = globalThis as { localStorage?: unknown };
    const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
    const data = new Map<string, string>();
    Object.defineProperty(host, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
      },
    });
    try {
      await show(shell(<Prose docKey="task:laptop:F1:brief" text="version one" />, false));
      await view?.unmount();
      const root = await show(shell(<Prose docKey="task:laptop:F1:brief" text="version two" />, false));
      expect(root.querySelector('[data-work-changed]')).not.toBeNull();
      const show2 = must(
        [...root.querySelectorAll('button')].find(item => item.textContent === 'Show changes'),
        'the button',
      );
      await interact(() => show2.click());
      expect(root.querySelector('[data-rendered-side="old"]')?.textContent).toContain('version one');
    } finally {
      if (original === undefined) delete host.localStorage;
      else Object.defineProperty(host, 'localStorage', original);
    }
  });
});

describe('TaskReferences', () => {
  it('links a task this machine holds, opens it in the Board, and leaves any other reference as text', async () => {
    const opened: string[] = [];
    const root = await show(
      shell(
        <TaskReferences connection={DAEMON} onNavigate={to => opened.push(to)} store={storeKnowing(['F12'])}>
          {taskProse('See &F12 and &F99')}
        </TaskReferences>,
        false,
      ),
    );
    const links = [...root.querySelectorAll('a[data-fy-reference]')];
    expect(links.map(link => link.textContent)).toEqual(['&F12']);
    // A real address on the machine this is drawn for, so a new tab or a middle click opens the task itself.
    expect(links[0]?.getAttribute('href')).toBe('/d/d1/board/F12');
    await interact(() => (links[0] as HTMLElement).click());
    expect(opened).toEqual(['/d/d1/board/F12']);
  });

  it('gives a proved task link the address of the machine it is drawn for, whatever the address bar says', async () => {
    const root = await show(
      shell(
        <TaskReferences connection={DAEMON} onNavigate={() => undefined} store={storeKnowing(['F4'])}>
          {taskProse('See &F4')}
        </TaskReferences>,
        false,
        'other machine',
      ),
    );
    expect(root.querySelector('a[data-fy-reference]')?.getAttribute('href')).toBe('/d/other%20machine/board/F4');
  });
});

describe('the task detail and the progress panel', () => {
  it('draw a task’s brief as a Work document and its progress with the one Work prose view', async () => {
    const withText = boardTask('F1', {
      brief: 'The **brief**',
      progress: { now: 'Doing it', doneSoFar: '', next: 'See &F1' },
    });
    const store = new DaemonBoardStore(
      fakePort({ card: async () => ({ card: withText, laneSet: laneSetFor() }) }),
      fakeEnvironment(),
    );
    view = await mount(
      shell(
        <BoardDetail
          machine={{ connection: laptop, name: 'Laptop' }}
          names={ferretNamer(new Map())}
          now={0}
          onClose={() => undefined}
          onNavigate={() => undefined}
          phone
          projectName={id => id}
          siblings={[]}
          store={store}
          taskId="F1"
        />,
        true,
      ),
    );
    await flush();
    expect(view.container.querySelector('[data-work-document]')?.getAttribute('data-work-document')).toBe(
      'd1:task:F1:brief',
    );
    expect(view.container.textContent).toContain('The **brief**');
    await view.unmount();

    const client = {
      call: async () => ({ task: withText, laneSet: laneSetFor() }),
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
});
