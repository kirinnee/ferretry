import { afterEach, describe, expect, it } from 'bun:test';
import { PENDING_PROSE_ATTRIBUTE, provideToShell } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { implementApp } from '@ferretry/kernel/manifest';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laneSetFor, laptop } from './board-support.ts';

ensureDom();

/**
 * A TASK'S WORDS ON ITS DETAIL: what "changed since you last read it" compares is the brief as the task wrote it, on the
 * machine it was read from; the glossary reaches the prose view as the task's terms (Durian draws them, `glossary-term.test.tsx`)
 * and is never a change to the source.
 */

/** While true, every prose view says it is still being made, as Durian's does while its worker reads. */
const gate = { held: false };

/** A prose view: the source as it was handed, its terms, and a word per use of a term that it owns as a React node, as Durian's are. */
function StandInProse({
  text,
  className,
  terms,
  onShown,
}: {
  text: string;
  className?: string;
  terms?: readonly { term: string }[];
  onShown?: (text: string) => void;
}) {
  // Like Durian's view, it says which text it drew.
  useEffect(() => onShown?.(text), [onShown, text]);
  const [open, setOpen] = useState<string | null>(null);
  const names = terms?.map(entry => entry.term) ?? [];
  const pattern = names.length === 0 ? null : new RegExp(`(${names.join('|')})`, 'giu');
  const parts = pattern === null ? [text] : text.split(pattern);
  return (
    <section
      className={className}
      data-mark="durian"
      data-source={text}
      data-terms={terms === undefined ? 'none' : names.join(',')}
      {...(gate.held ? { [PENDING_PROSE_ATTRIBUTE]: '' } : {})}
    >
      {parts.map((part, at) =>
        names.includes(part.toLowerCase()) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their place, as Durian's nodes
          <span key={at}>
            <button data-fake-term={part} onClick={() => setOpen(part)} type="button">
              {part}
            </button>
            {open === part ? <span data-card-term-tip={part} /> : null}
          </span>
        ) : (
          part
        ),
      )}
    </section>
  );
}

const shell = (child: ReactNode, daemon: string, provided: boolean): ReactElement => {
  const manifest = {
    id: 'conversation',
    title: 'conversation',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
  };
  const app = provideToShell(implementApp(manifest as never, { build: () => ({}) }), { prose: StandInProse });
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
/** What the daemon serves for the task now, and the store the open detail reads it through. */
let served = boardTask('F1');
let openStore: DaemonBoardStore | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  gate.held = false;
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
  served = task;
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: served, laneSet: laneSetFor() }) }),
    fakeEnvironment(),
  );
  openStore = store;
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

describe('the glossary is the task’s terms handed to its texts, never a change to what is drawn or compared', () => {
  const brief = ['Upgrade the cache.', '', '```terminal', '$ echo cache', '```'].join('\n');
  const cache = [{ term: 'cache', meaning: 'saved work' }];
  const termsOf = (root: ParentNode, where: string): (string | null | undefined)[] =>
    [...root.querySelectorAll(`${where} section[data-terms]`)].map(item => item.getAttribute('data-terms'));

  it('hands the renderer the brief exactly as written', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief, terms: cache }), 'm1', true);
    const source = root.querySelector('[data-section="brief"] section[data-mark="durian"]');
    expect(source?.getAttribute('data-source')).toBe(brief);
  });

  it('hands the terms to every text of the task, and to none of the chrome around them', async () => {
    freshStorage();
    const root = await detail(
      boardTask('F1', {
        summary: 'About the cache',
        premise: 'The cache is cold.',
        context: 'Because the cache moved.',
        progress: { now: 'Warming the cache', doneSoFar: 'Found the cache', next: 'Test the cache' },
        howToTest: 'Check the cache.',
        brief: 'Upgrade the cache.',
        clarifications: [
          {
            at: '2026-08-01T09:30:00.000Z',
            by: { kind: 'owner', via: 'admin-token' },
            text: 'Cache only.',
            source: 'session:x',
          },
        ],
        terms: cache,
      }),
      'm1',
      true,
    );
    // Premise, context, progress (3), the ask, a clarification, How to test and the brief: all with the glossary.
    const sections = [...root.querySelectorAll('section[data-terms]')].map(item => item.getAttribute('data-terms'));
    expect(sections.filter(value => value === 'cache').length).toBeGreaterThanOrEqual(8);
    // The summary line is not one of the texts the glossary explains, and the Terms table explains the terms itself.
    expect(termsOf(root, '[data-section="summary"]')).toEqual(['none']);
    expect(termsOf(root, '[data-section="terms"]')).toEqual(['none']);
  });

  it('shows the shell’s own Markdown no terms, and a code block as it was written', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief, terms: cache }), 'm1', false);
    const inBrief = root.querySelector('[data-section="brief"]') as HTMLElement;
    expect(inBrief.querySelector('pre')?.textContent).toContain('$ echo cache');
    expect(inBrief.querySelectorAll('a').length).toBe(0);
    // Every term is still listed in the Terms table.
    expect(root.querySelector('[data-section="terms"]')?.textContent).toContain('saved work');
  });

  it('does not call a brief rewritten when only another text of the task moved', async () => {
    const data = freshStorage();
    await detail(
      boardTask('F1', {
        brief: 'Upgrade the cache.',
        terms: cache,
        progress: { now: 'Working', doneSoFar: '', next: '' },
      }),
      'm1',
    );
    const root = await reopen(
      boardTask('F1', {
        brief: 'Upgrade the cache.',
        terms: cache,
        progress: { now: 'Working on the cache', doneSoFar: '', next: '' },
      }),
      'm1',
    );
    expect(root.querySelector('[data-section="brief"] [data-work-changed]')).toBeNull();
    // What is remembered is the brief's own words.
    expect(JSON.parse(data.get('fy-work-last-read-v1') ?? '{}')['m1:task:F1:brief'].text).toBe('Upgrade the cache.');
  });

  it('draws the previous version of a rewritten brief with no terms, and the version now with them (review r3 #3)', async () => {
    freshStorage();
    await detail(boardTask('F1', { brief: 'Use the disk.', terms: cache }), 'm1', true);
    const root = await reopen(boardTask('F1', { brief: 'Use the cache.', terms: cache }), 'm1', true);
    expect(root.querySelector('[data-work-changed]')).not.toBeNull();
    // The banner and its labels hold no term: they are not prose of the task.
    expect(termsOf(root, '[data-work-changed]')).toEqual([]);
    await interact(() =>
      must(root.querySelector('[data-work-changed] button'), 'show').dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      ),
    );
    expect(termsOf(root, '[data-rendered-side="new"]')).toEqual(['cache']);
    expect(termsOf(root, '[data-rendered-side="old"]')).toEqual(['none']);
    expect(root.querySelector('[data-rendered-side="old"] [data-fake-term]')).toBeNull();
  });
});

describe('a term the reader is on survives a task refresh', () => {
  const cache = [{ term: 'cache', meaning: 'saved work' }];

  it('keeps the very node focused, and its tip open, when the task is re-read with a new title and the same terms in a new array', async () => {
    freshStorage();
    const root = await detail(
      boardTask('F1', { title: 'Old title', brief: 'Warm the cache first.', terms: cache }),
      'm1',
      true,
    );
    const word = must(root.querySelector('[data-fake-term]'), 'the term') as HTMLElement;
    word.focus();
    await interact(() => word.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(root.querySelector('[data-card-term-tip="cache"]')).not.toBeNull();
    served = boardTask('F1', {
      title: 'New title',
      brief: 'Warm the cache first.',
      terms: cache.map(entry => ({ ...entry })),
    });
    await interact(async () => {
      await openStore?.reconcile(laptop.daemonId, [served.id]);
    });
    await flush();
    expect(root.textContent).toContain('New title');
    expect(root.querySelector('[data-fake-term]')).toBe(word);
    expect(document.activeElement).toBe(word);
    expect(root.querySelector('[data-card-term-tip="cache"]')).not.toBeNull();
  });

  it('leaves a focus in another pane alone when this one is refreshed', async () => {
    freshStorage();
    const other = document.createElement('button');
    document.body.append(other);
    try {
      const root = await detail(
        boardTask('F1', { title: 'Old title', brief: 'Warm the cache first.', terms: cache }),
        'm1',
        true,
      );
      other.focus();
      served = boardTask('F1', { title: 'New title', brief: 'Warm the cache first, then wait.', terms: cache });
      await interact(async () => {
        await openStore?.reconcile(laptop.daemonId, [served.id]);
      });
      await flush();
      expect(root.textContent).toContain('then wait');
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });
});

describe('the last-read brief is recorded only once it has been shown (review r3 #4)', () => {
  it('records nothing for a task detail left while its prose was still being made, and the next visit claims no change', async () => {
    const data = freshStorage();
    gate.held = true;
    await detail(boardTask('F1', { brief: 'First words' }), 'm1', true);
    expect(data.get('fy-work-last-read-v1')).toBeUndefined();
    await view?.unmount();
    view = null;
    gate.held = false;
    const root = await detail(boardTask('F1', { brief: 'Rewritten words' }), 'm1', true);
    expect(root.querySelector('[data-work-changed]')).toBeNull();
    expect(JSON.parse(data.get('fy-work-last-read-v1') ?? '{}')['m1:task:F1:brief'].text).toBe('Rewritten words');
  });
});
