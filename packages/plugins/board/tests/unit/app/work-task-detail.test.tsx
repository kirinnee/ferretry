import { afterEach, describe, expect, it } from 'bun:test';
import {
  clearForegroundPinScope,
  deviceHeights,
  heightKey,
  PENDING_PROSE_ATTRIBUTE,
  PROSE_WORDS_HOOK,
  provideToShell,
  registerComposerQuoteTarget,
  setForegroundPinScope,
  ShownTextProvider,
} from '@ferretry/app';
import {
  ensureDom,
  forgetPageLines,
  interact,
  type Mounted,
  mount,
  must,
  pageSays,
  QuoteSelection,
  settleUntil,
  ShellContext,
  WithViewPlace,
} from '@ferretry/app/testing';
import { implementApp } from '@ferretry/kernel/manifest';
import { type ReactElement, type ReactNode, useState } from 'react';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { HistorySection } from '../../../app/views/detail/board-detail-sections.tsx';
import { ApprovedProse } from '../../../app/views/prose.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';

ensureDom();

/**
 * A TASK'S WORDS ON ITS DETAIL: the glossary reaches the prose view as the task's terms (Durian draws them,
 * `glossary-term.test.tsx`) and is never a change to the source; a text that is still being read holds the height it had when
 * this device last drew it, on the machine it was read from.
 */

/** While true, every prose view says it is still being made, as Durian's does while its worker reads. */
const gate = { held: false };

/** A prose view: the source as it was handed, its terms, and a word per use of a term that it owns as a React node, as Durian's are. */
function StandInProse({
  text,
  by,
  className,
  terms,
}: {
  text: string;
  by?: string;
  className?: string;
  terms?: readonly { term: string }[];
}) {
  const [open, setOpen] = useState<string | null>(null);
  const names = terms?.map(entry => entry.term) ?? [];
  const pattern = names.length === 0 ? null : new RegExp(`(${names.join('|')})`, 'giu');
  const parts = pattern === null ? [text] : text.split(pattern);
  return (
    <section
      className={className}
      data-by={by}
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
  const runtime = {
    surfaces,
    standing: () => ({ state: 'allowed' }),
    subscribe: () => () => undefined,
    appHook: (_daemon: string, name: string): unknown => hooks[name],
  };
  return (
    <ShellContext.Provider value={{ runtime, plan: { panels: () => [], named: () => undefined } } as never}>
      <WithViewPlace place={{ daemon, machine: 'Durian', authorityOf: () => ({ kind: 'open' }) } as never}>
        {child}
      </WithViewPlace>
    </ShellContext.Provider>
  );
};

/** The app hooks some plugin gives on this machine in a test (by name). */
let hooks: Record<string, unknown> = {};
let view: Mounted | null = null;
let restore: () => void = () => undefined;
/** What the daemon serves for the task now, and the store the open detail reads it through. */
let served = boardTask('F1');
let openStore: DaemonBoardStore | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  gate.held = false;
  hooks = {};
  restore();
});

/** A fresh browser storage for one test, so no memory of another leaks in or out. */
const freshStorage = (): Map<string, string> => {
  // Called again in one test, the stand-in of before is no original: the browser's own storage comes back first.
  restore();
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

let closes = 0;
const detail = async (task: ReturnType<typeof boardTask>, daemon: string, provided = false): Promise<HTMLElement> => {
  served = task;
  const store = new DaemonBoardStore(fakePort({ card: async () => ({ card: served }) }), fakeEnvironment());
  openStore = store;
  view = await mount(
    shell(
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={0}
        onClose={() => {
          closes += 1;
        }}
        onNavigate={() => undefined}
        projectName={id => id}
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

describe('words marked in a task are quoted with its reference', () => {
  it('into the message box of the machine the SHELL names, not the one the board calls its own', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.' }), 'garden', true);
    const button = await mount(<QuoteSelection />);
    const scope = { daemonId: 'garden', ferretId: 'zoe' };
    let draft = 'kept';
    const dispose = registerComposerQuoteTarget({
      ...scope,
      draft: () => draft,
      replaceDraft: next => {
        draft = next;
      },
    });
    setForegroundPinScope(scope);
    try {
      await interact(async () => {
        const words = must(root.querySelector('[data-section="brief"] section[data-mark="durian"]'), 'the brief');
        const range = document.createRange();
        range.selectNodeContents(words);
        const selection = must(window.getSelection(), 'a selection');
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise(done => setTimeout(done, 40));
      });
      const quote = must(document.querySelector<HTMLButtonElement>('[data-quote-button="box"]'), 'the Quote button');
      await interact(async () => quote.click());
      // The page says where the quote went one frame later: waited for, and cleared, or the next test file reads it.
      await settleUntil(() => pageSays().length > 0, 'the page says where the quote went', interact);
      expect(draft).toContain('kept');
      expect(draft).toContain('&F1\n> Upgrade the cache.');
    } finally {
      clearForegroundPinScope(scope);
      dispose();
      await button.unmount();
      forgetPageLines();
    }
  });
});

describe('a text of a task holds the height it had on this device while it is still being read', () => {
  /** The key a height is kept under here: nothing in this test scrolls, so the room is the window. */
  const roomKey = (doc: string): string => heightKey(doc, window.innerWidth);
  /** The height the box around the section drawn for `where` holds right now. */
  const held = (root: ParentNode, where: string): string | undefined => boxOf(root, where)?.style.height;
  const boxOf = (root: ParentNode, where: string): HTMLElement | null =>
    root.querySelector(`${where} section[data-mark="durian"]`)?.parentElement as HTMLElement | null;

  it('holds the brief at its remembered height on a revisit, on that machine only', async () => {
    freshStorage();
    deviceHeights.remember(roomKey('held-a\u0000task:F1:brief'), 321);
    gate.held = true;
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.' }), 'held-a', true);
    expect(held(root, '[data-section="brief"]')).toBe('321px');
    expect(boxOf(root, '[data-section="brief"]')?.style.overflow).toBe('hidden');
    // Machine B's F1 is another document: nothing is held for it, and a first view may settle once.
    const other = await reopen(boardTask('F1', { brief: 'Upgrade the cache.' }), 'held-b', true);
    expect(held(other, '[data-section="brief"]')).toBe('');
  });

  it('lets go of the height the moment nothing is pending', async () => {
    freshStorage();
    deviceHeights.remember(roomKey('held-c\u0000task:F1:brief'), 321);
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.' }), 'held-c', true);
    expect(held(root, '[data-section="brief"]')).toBe('');
    expect(boxOf(root, '[data-section="brief"]')?.style.overflow).toBe('');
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

describe('Escape on a task page', () => {
  it('closes the meaning of a word that stands open first, and the page with the next one', async () => {
    freshStorage();
    closes = 0;
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.' }), 'garden');
    const page = root.querySelector('article.fy-board-detail');
    const word = document.createElement('button');
    word.setAttribute('aria-haspopup', 'dialog');
    word.setAttribute('aria-expanded', 'true');
    page?.append(word);
    const press = () =>
      interact(() =>
        word.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
      );
    await press();
    expect(closes).toBe(0);
    word.setAttribute('aria-expanded', 'false');
    await press();
    expect(closes).toBe(1);
  });
});

describe('the words that explain a task’s texts come from the place that keeps them, behind the task’s own', () => {
  const termsIn = (root: ParentNode): (string | null)[] =>
    [...root.querySelectorAll('section[data-terms]')].map(item => item.getAttribute('data-terms'));
  const OWN = [{ term: 'Lane', meaning: 'A column of the board.' }];
  // The same list every time, as the plugin gives it while nothing changed (a new one each time would never settle).
  const WORDS = [{ term: 'cache', meaning: 'work kept for later', from: 'From the project' }];

  it('asks once for the task it shows, and its own terms stand first in every text', async () => {
    freshStorage();
    const asked: unknown[] = [];
    hooks = {
      [PROSE_WORDS_HOOK]: {
        read: () => WORDS,
        watch: (shown: unknown) => {
          asked.push(shown);
          return () => undefined;
        },
      },
    };
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.', terms: OWN }), 'garden', true);
    expect(asked).toEqual([{ task: 'F1' }]);
    const seen = termsIn(root);
    expect(seen).toContain('Lane,cache');
    expect(seen).not.toContain('Lane');
  });

  it('says no word of the place that keeps them in an approved plan: only the task’s own terms stand there', async () => {
    freshStorage();
    hooks = {
      [PROSE_WORDS_HOOK]: { read: () => WORDS, watch: () => () => undefined },
    };
    view = await mount(
      shell(
        <ShownTextProvider shown={{ task: 'F1' }}>
          <ApprovedProse terms={OWN} text="Upgrade the cache." />
        </ShownTextProvider>,
        'garden',
        true,
      ),
    );
    await flush();
    expect(termsIn(view.container)).toEqual(['Lane']);
  });

  it('asks nothing and draws only the task’s own terms where no plugin gives words', async () => {
    freshStorage();
    const root = await detail(boardTask('F1', { brief: 'Upgrade the cache.', terms: OWN }), 'garden', true);
    const seen = termsIn(root);
    expect(seen).toContain('Lane');
    expect(seen).not.toContain('Lane,cache');
  });
});

describe('whose words a task’s page draws', () => {
  const at = '2026-08-01T09:00:00.000Z';
  const [person, ferret, program] = [
    { kind: 'owner' },
    { kind: 'ferret', name: 'vela', ferret: 'mvuc7tsf-0c3d50df' },
    { kind: 'daemon' },
  ];
  const by = (root: Element, text: string): string | null | undefined =>
    root.querySelector(`[data-source="${text}"]`)?.getAttribute('data-by');

  it('are the person’s in the history where the person clarified it or gave a reason, and the ferret’s where the ferret did', async () => {
    freshStorage();
    const history = [
      { seq: 1, at, actor: person, type: 'clarified', text: 'a clarification' },
      { seq: 2, at, actor: person, type: 'dropped', reason: 'a reason' },
      { seq: 3, at, actor: ferret, type: 'note', text: 'a note' },
      { seq: 4, at, actor: program, type: 'note', text: 'a line of the program' },
    ];
    const task = { ...boardTask('F1'), history } as ReturnType<typeof boardTask>;
    view = await mount(shell(<HistorySection names={id => id} now={Date.parse(at)} task={task} />, 'garden', true));
    await flush();
    const root = view.container;
    expect(by(root, 'a clarification')).toBe('person');
    expect(by(root, 'a reason')).toBe('person');
    expect(by(root, 'a note')).toBe('ferret');
    // Nobody knows whose those are: an interactive part in them waits for a press.
    expect(by(root, 'a line of the program')).toBeNull();
  });

  it('are whoever’s last dropped it, over the whole page', async () => {
    const dropped = { reason: 'not this year', at };
    const drop = (seq: number, actor: object) => ({ seq, at, actor, type: 'dropped', reason: 'not this year' });
    for (const [history, whose] of [
      [[drop(1, ferret), drop(2, person)], 'person'],
      [[drop(2, ferret), drop(1, person)], 'ferret'],
      [[], null],
    ] as const) {
      freshStorage();
      const root = await detail(
        { ...boardTask('F1'), dropped, history } as unknown as ReturnType<typeof boardTask>,
        'garden',
        true,
      );
      expect(by(must(root.querySelector('[data-state="dropped"]'), 'the line'), 'not this year')).toBe(whose);
      await view?.unmount();
      view = null;
    }
  });
});
