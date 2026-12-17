import { afterEach, describe, expect, it } from 'bun:test';
import { provideToShell } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { implementApp } from '@ferretry/kernel/manifest';
import type { ReactElement, ReactNode } from 'react';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { TermLayer } from '../../../app/views/detail/task-terms.tsx';
import { taskProse } from '../../../app/views/prose.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laneSetFor, laptop } from './board-support.ts';

ensureDom();

/**
 * A TASK'S WORDS ON ITS DETAIL: what "changed since you last read it" compares is the brief as the task wrote it, on the
 * machine it was read from; the glossary is marked on what is drawn and never reaches the renderer's source.
 */

const shell = (child: ReactNode, daemon: string, provided: boolean): ReactElement => {
  const manifest = {
    id: 'conversation',
    title: 'conversation',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
  };
  const app = provideToShell(implementApp(manifest as never, { build: () => ({}) }), {
    // Records the source it was handed, as Durian would read it.
    prose: ({ text, className }) => (
      <section className={className} data-mark="durian" data-source={text}>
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
let restore: () => void = () => undefined;
afterEach(async () => {
  await view?.unmount();
  view = null;
  restore();
});

/** A fresh browser storage for one test, so no memory of another leaks in or out. */
const freshStorage = (): Map<string, string> => {
  const host = globalThis as { localStorage?: unknown };
  const original = Object.getOwnPropertyDescriptor(host, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(host, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });
  restore = () => {
    if (original === undefined) delete host.localStorage;
    else Object.defineProperty(host, 'localStorage', original);
  };
  return data;
};

const detail = async (task: ReturnType<typeof boardTask>, daemon: string, provided = false): Promise<HTMLElement> => {
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: task, laneSet: laneSetFor() }) }),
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
        taskId={task.id}
      />,
      daemon,
      provided,
    ),
  );
  await flush();
  return view.container;
};
const reopen = async (task: ReturnType<typeof boardTask>, daemon: string, provided = false): Promise<HTMLElement> => {
  await view?.unmount();
  return detail(task, daemon, provided);
};

describe('the brief on a task detail is remembered per machine', () => {
  it('does not read machine B’s F1 as a rewrite of machine A’s F1', async () => {
    const data = freshStorage();
    await detail(boardTask('F1', { brief: 'Task on machine A' }), 'machine-a');
    const root = await reopen(boardTask('F1', { brief: 'Task on machine B' }), 'machine-b');
    expect(root.querySelector('[data-work-changed]')).toBeNull();
    expect(Object.keys(JSON.parse(data.get('fy-work-last-read-v1') ?? '{}')).sort()).toEqual([
      'machine-a:task:F1:brief',
      'machine-b:task:F1:brief',
    ]);
    // Each machine's own rewrite is a rewrite, and shows ITS previous brief.
    const again = await reopen(boardTask('F1', { brief: 'Task on machine B, rewritten' }), 'machine-b');
    expect(again.querySelector('[data-work-changed]')).not.toBeNull();
    await interact(() =>
      must(again.querySelector('[data-work-changed] button'), 'show').dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      ),
    );
    expect(again.querySelector('[data-rendered-side="old"]')?.textContent).toContain('Task on machine B');
    expect(again.querySelector('[data-rendered-side="old"]')?.textContent).not.toContain('machine A');
  });
});

describe('the glossary never reaches the source', () => {
  const brief = ['Upgrade the cache.', '', '```terminal', '$ echo cache', '```'].join('\n');
  const terms = [
    { term: 'terminal', meaning: 'a shell window' },
    { term: 'cache', meaning: 'saved work' },
  ];

  it('hands the renderer the brief exactly as written, and marks the words that are drawn', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief, terms }), 'm1', true);
    const source = root.querySelector('[data-section="brief"] section[data-mark="durian"]');
    expect(source?.getAttribute('data-source')).toBe(brief);
    expect(source?.getAttribute('data-source')).not.toContain('fy-term');
  });

  it('marks prose and leaves a code block alone, on the shell’s own Markdown', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief, terms }), 'm1', false);
    const inBrief = root.querySelector('[data-section="brief"]') as HTMLElement;
    expect([...inBrief.querySelectorAll('a[href^="#fy-term-"]')].map(a => a.textContent)).toEqual(['cache']);
    expect(inBrief.querySelector('pre')?.textContent).toContain('$ echo cache');
    expect(inBrief.querySelector('pre a')).toBeNull();
  });

  it('does not call a brief rewritten when only another text of the task moved the first use of a term', async () => {
    const data = freshStorage();
    const first = boardTask('F1', {
      brief: 'Upgrade the cache.',
      terms: [{ term: 'cache', meaning: 'saved work' }],
      progress: { now: 'Working', doneSoFar: '', next: '' },
    });
    await detail(first, 'm1');
    const second = boardTask('F1', {
      brief: 'Upgrade the cache.',
      terms: [{ term: 'cache', meaning: 'saved work' }],
      progress: { now: 'Working on the cache', doneSoFar: '', next: '' },
    });
    const root = await reopen(second, 'm1');
    expect(root.querySelector('[data-section="brief"] [data-work-changed]')).toBeNull();
    // What is remembered is the brief's own words.
    expect(JSON.parse(data.get('fy-work-last-read-v1') ?? '{}')['m1:task:F1:brief'].text).toBe('Upgrade the cache.');
  });
});

describe('TermLayer', () => {
  const terms = [{ term: 'cache', meaning: 'saved **work**' }];
  const layer = async (): Promise<HTMLElement> => {
    view = await mount(
      shell(
        <TermLayer renderProse={taskProse} terms={terms}>
          <p>Warm the cache first.</p>
          <p>
            <button type="button">after</button>
          </p>
        </TermLayer>,
        'm1',
        false,
      ),
    );
    return view.container;
  };
  const press = async (target: Element, init: KeyboardEventInit | null = null): Promise<void> =>
    await interact(() =>
      init === null
        ? target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        : target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })),
    );

  it('marks the term in what is drawn, and a tap shows what it means under it, once', async () => {
    const root = await layer();
    const link = must(root.querySelector('a[href="#fy-term-0"]'), 'the term');
    expect(link.textContent).toBe('cache');
    await press(link);
    expect(root.querySelector('[data-card-term-tip="cache"]')?.textContent).toContain('saved');
    expect(root.querySelector('[data-card-term-tip="cache"] strong')?.textContent).toBe('cache');
    // The tip's own words are never marked.
    expect(root.querySelectorAll('a[href^="#fy-term-"]').length).toBe(1);
    // The same term again closes it.
    await press(must(root.querySelector('a[href="#fy-term-0"]'), 'the term'));
    expect(root.querySelector('[data-card-term-tip]')).toBeNull();
  });

  it('closes on Escape and on a tap elsewhere, and a key that is not Escape leaves it open', async () => {
    const root = await layer();
    await press(must(root.querySelector('a[href="#fy-term-0"]'), 'the term'));
    await press(root.querySelector('.fy-terms-layer') as Element, { key: 'a' });
    expect(root.querySelector('[data-card-term-tip]')).not.toBeNull();
    await press(root.querySelector('.fy-terms-layer') as Element, { key: 'Escape' });
    expect(root.querySelector('[data-card-term-tip]')).toBeNull();
    await press(must(root.querySelector('a[href="#fy-term-0"]'), 'the term'));
    await press(must(root.querySelector('button'), 'elsewhere'));
    expect(root.querySelector('[data-card-term-tip]')).toBeNull();
    // Escape with nothing open is not taken.
    await press(root.querySelector('.fy-terms-layer') as Element, { key: 'Escape' });
  });

  it('marks again when what is drawn changes, and takes its marks back when it goes', async () => {
    const root = await layer();
    const text = must(root.querySelector('p')?.firstChild, 'the paragraph text') as Text;
    // The renderer rewrites its own node.
    await interact(async () => {
      text.data = 'A different cache sentence.';
      await Promise.resolve();
    });
    await flush();
    expect(root.querySelector('p')?.textContent).toBe('A different cache sentence.');
    expect([...root.querySelectorAll('a[href^="#fy-term-"]')].map(a => a.textContent)).toEqual(['cache']);
    await view?.unmount();
    view = null;
  });

  it('draws plainly with no terms', async () => {
    view = await mount(
      shell(
        <TermLayer renderProse={taskProse} terms={[]}>
          <p>cache</p>
        </TermLayer>,
        'm1',
        false,
      ),
    );
    expect(view.container.querySelector('a')).toBeNull();
  });
});
