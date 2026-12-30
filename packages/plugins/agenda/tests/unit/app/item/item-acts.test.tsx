/**
 * THE BUTTON OF AN ACT ON AN ITEM'S PAGE: one act at the bottom, several each in its own tab with a list that ticks itself. The press goes to the question itself
 * under the version that was read, waits for the machine, and is never kept to be sent later.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  RouterProvider,
  ShellContext,
  WithViewPlace,
} from '@ferretry/app/testing';
import {
  COMING_DRAWING_ATTRIBUTE,
  DRAWING_PLACE_ATTRIBUTE,
  END_LOOKS,
  END_STAYS_MS,
  forgetStoodPress,
  publishRequestFeed,
  RequestButtons,
  type RequestCard,
  STOOD_STILL,
  viewerClock,
} from '@ferretry/app';
import { type ReactNode, useEffect } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { isAgendaItemWorkSlotProps, type SpecSeen } from '../../../../contract/slots.ts';
import { click, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});

/** The page reads its item over a few turns, one of them of the clock. */
const settle = async (): Promise<void> => {
  await spin();
  await interact(async () => await new Promise(resolve => setTimeout(resolve, 5)));
  await spin();
};

/** The half second in which a button that has just become the yes stays off, ended by a test instead of by the clock. */
const halves = new Map<unknown, () => void>();
/** The moment the end of a text with a drawing has to stay in sight, ended the same way. */
const stays = new Map<unknown, () => void>();
/** The looks at the last line while the yes waits: a test says when one goes by. */
const looks = new Map<unknown, () => void>();
beforeEach(() => {
  const { setTimeout: later, clearTimeout: drop, setInterval: every, clearInterval: end } = globalThis;
  globalThis.setInterval = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== END_STAYS_MS / END_LOOKS) return every(run, ms, ...(rest as []));
    const handle = {};
    looks.set(handle, run);
    return handle;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((handle: ReturnType<typeof setInterval>) => {
    if (!looks.delete(handle)) end(handle);
  }) as typeof clearInterval;
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    const handle = later(run, ms, ...(rest as []));
    if (ms === 500) halves.set(handle, run);
    if (ms === END_STAYS_MS / END_LOOKS) stays.set(handle, run);
    return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
    halves.delete(handle);
    stays.delete(handle);
    drop(handle);
  }) as typeof clearTimeout;
  giveBack = () => {
    globalThis.setTimeout = later;
    globalThis.clearTimeout = drop;
    globalThis.setInterval = every;
    globalThis.clearInterval = end;
    looks.clear();
    halves.clear();
    stays.clear();
  };
});
let giveBack = (): void => undefined;
afterEach(() => giveBack());

/** The end of a text comes into sight when a test says so; `far` holds it below the edge. */
const Real = globalThis.IntersectionObserver;
const watched = new Set<() => void>();
let far = false;
beforeEach(() => {
  far = false;
  globalThis.IntersectionObserver = class {
    private readonly tell: () => void;
    constructor(hear: (seen: readonly object[]) => void) {
      const box = { height: 100 };
      this.tell = () =>
        hear([{ isIntersecting: !far, intersectionRatio: far ? 0 : 1, intersectionRect: box, rootBounds: box }]);
    }
    observe(): void {
      watched.add(this.tell);
      queueMicrotask(this.tell);
    }
    disconnect(): void {
      watched.delete(this.tell);
    }
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  watched.clear();
  globalThis.IntersectionObserver = Real;
});

const act = (thing: string, over: Record<string, unknown> = {}) => ({
  id: `A${thing.slice(1)}0`,
  kind: 'spec',
  thing,
  version: 1,
  asked: 3,
  title: `Approve the spec: The work of ${thing}`,
  state: 'open',
  ...over,
});
const ended = (said: string, words = 'Approve') => ({
  state: 'ended',
  ended: { said, words, at: '2026-12-09T10:00:00.000Z' },
});
const GOT_IT = { type: 'got-it' };
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'red', label: 'Red' },
    { id: 'blue', label: 'Blue' },
  ],
  recommended: 'red',
  why: 'It is seen from far away.',
};

const open = async (
  tasks: readonly string[],
  hung: readonly unknown[],
  options: {
    readonly says?: Partial<SpecSeen>;
    /** What stands in the text the Board shows. */
    readonly text?: ReactNode;
    readonly action?: object;
    /** What the question of an act says to look at first; `fails`: it cannot be read. */
    readonly note?: string;
    readonly over?: object;
    /** What the ferret says on the first tab. */
    readonly now?: string;
    /** Conversation's view draws the words. */
    readonly boxes?: boolean;
    readonly talk?: object;
    readonly onItem?: (row: { readonly id: string }) => void;
    /** The machine refuses this device every answer. */
    readonly mayNot?: boolean;
  } = {},
) => {
  const world = askWorld();
  const action = options.action ?? GOT_IT;
  world.daemon.asks.A9 = full(9, { type: 'agenda', raiser: 'ferret-1' } as never);
  const item = (acts: readonly unknown[]) => ({
    id: 'A9',
    etag: 'A9.v1',
    state: 'open',
    waiting: 'owner',
    agenda: {
      title: 'The shop page is slow',
      premise: 'The page is slow.',
      context: '',
      whereWeAre: options.now ?? 'The cause is found.\n\nRead each spec.',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'I build it.' }],
    },
    action,
    page: {
      v: 1,
      type: action === GOT_IT ? 'got-it' : 'choice',
      overview: [{ label: 'You wanted', text: 'A quick page' }],
      leftOut: [],
      tabs: tasks.map(task => ({ id: task.toLowerCase(), fromWork: 'spec', task })),
      ticks: { round: 1, done: {} },
    },
    hung: acts,
    ...options.over,
  });
  world.daemon.agendas.A9 = item(hung);
  const question = (id: string) => ({
    id,
    etag: `${id}.v3`,
    state: 'open',
    agenda: {
      title: 'Approve the spec',
      premise: '',
      context: '',
      whereWeAre: options.note ?? 'Look first: a grey box stands there.',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: CHOICE, after: 'Work starts.' }],
    },
    action: CHOICE,
  });
  if (options.note !== 'fails')
    for (const each of hung as readonly { id: string }[]) world.daemon.agendas[each.id] = question(each.id);
  const pressed: { readonly id: string | undefined; readonly body: unknown; readonly route: string }[] = [];
  let refuse: Error | undefined;
  const hear = (route: string) => (init: { params?: Record<string, string> }) => {
    pressed.push({ id: init.params?.id, body: (init as { body?: unknown }).body, route });
    return refuse ?? { ok: true };
  };
  world.daemon.routes = {
    'POST /v1/agendas/:id/answer': hear('answer'),
    'POST /v1/agendas/:id/show-button': hear('show'),
    ...(options.talk === undefined ? {} : { 'GET /v1/agendas/:id/talk': () => options.talk }),
  };
  const table = tableOf(world);
  const Panel = (props: Record<string, unknown>) => {
    const slot = isAgendaItemWorkSlotProps(props) ? props : undefined;
    // biome-ignore lint/correctness/useExhaustiveDependencies: it says what it shows once, as it opens
    useEffect(() => {
      if (slot?.kind === 'spec')
        slot.onSpec?.({
          task: slot.task,
          version: 1,
          newest: 1,
          canApprove: true,
          whole: true,
          asks: (hung as readonly { thing: string; id: string }[]).find(each => each.thing === slot.task)?.id,
          ...options.says,
        });
    }, []);
    return slot?.kind === 'documents' ? null : (
      <div data-board-view="">
        The spec of {slot?.task}
        {options.text}
      </div>
    );
  };
  /** Conversation's view, as far as this file asks: the words, and whether a merge box may stand in them. */
  const Prose = ({ text, mergeCards }: { readonly text: string; readonly mergeCards?: boolean }) => (
    <div data-probe-boxes={mergeCards === true ? 'may' : 'never'}>{text}</div>
  );
  const shell = {
    runtime: {
      surfaces: [{ id: 'conversation', manifest: { ui: {} }, app: { shell: { prose: Prose } } }],
      standing: () => ({ state: options.boxes === true ? 'allowed' : 'blocked' }),
      uiHidden: () => false,
      appHook: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      lockedDaemons: () => NONE_LOCKED,
      reach: () => ({}),
      place: () => null,
      half: () => ({ kind: 'ready', panels: { 'item-work': Panel } }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) => (slot === 'agenda.item-work' ? [{ plugin: 'board', id: 'item-work', order: 1 }] : []),
    },
  } as never;
  const view = await mount(
    <ShellContext.Provider value={shell}>
      <WithViewPlace
        place={
          {
            daemon: table.runtime.connection.daemonId,
            machine: 'studio',
            online: true,
            authorityOf: () =>
              options.mayNot === true ? { kind: 'refused', refusal: 'device-not-granted' } : { kind: 'open' },
          } as never
        }
      >
        <RouterProvider>
          <AskPage ask="A9" onBack={() => {}} onItem={options.onItem} runtime={table.runtime} />
        </RouterProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  );
  mounted = view;
  await settle();
  const root = view.container;
  const find = (what: string) => root.querySelector<HTMLButtonElement>(what);
  return {
    root,
    daemon: table.runtime.connection.daemonId as string,
    pressed,
    find,
    /** The half second in which a button that has just become the yes stays off. */
    ripen: async () => {
      await settle();
      await interact(() => {
        for (const run of [...halves.values()]) run();
        halves.clear();
      });
      await settle();
    },
    tab: async (name: string) => {
      const found = [...root.querySelectorAll<HTMLElement>('[data-item-tab]')].find(each =>
        each.textContent?.includes(name),
      );
      if (found === undefined) throw new Error(`no tab ${name}`);
      await interact(() => found.click());
      await settle();
    },
    refuseWith: (error: Error | undefined) => {
      refuse = error;
    },
    /** The same, and nobody told this page. */
    quietly: (acts: readonly unknown[], over: object = {}) => {
      world.daemon.agendas.A9 = { ...item(acts), ...over };
    },
    /** The machine says the acts stand otherwise now. */
    becomes: async (acts: readonly unknown[], over: object = {}) => {
      world.daemon.agendas.A9 = { ...item(acts), ...over };
      await interact(() => world.changed());
      await settle();
    },
  };
};

describe('a merge box on an item with an act', () => {
  it('may stand in what the ferret says under "Now", and never in the note over the yes to a document, nor in History', async () => {
    const token = '%merge:octo-fake/garden#7';
    const page = await open(['F1'], [act('F1')], {
      boxes: true,
      note: token,
      now: token,
      over: { talk: 1 },
      talk: {
        entries: [{ kind: 'answer', round: 0, by: 'ferret-1', at: '2026-12-09T10:00:00.000Z', words: token }],
        left: 0,
        older: false,
      },
    });
    const now = page.find('[data-ask-part="now"] [data-probe-boxes]');
    expect([now?.textContent, now?.dataset.probeBoxes]).toEqual([token, 'may']);
    // The item waits, and what stands on its page can be pressed.
    expect(now?.closest('[inert]')).toBeNull();
    await click(page.root, '[data-item-below-fold="history"] button');
    await settle();
    const said = page.find('[data-item-talk-ferret] [data-probe-boxes]');
    expect([said?.textContent, said?.dataset.probeBoxes]).toEqual([token, 'never']);
    await click(page.root, '[data-answer="act:read"]');
    await settle();
    const note = page.find('[data-act-note="F1"] [data-probe-boxes]');
    expect([note?.textContent, note?.dataset.probeBoxes]).toEqual([token, 'never']);
  });
});

describe('one act: the bottom button', () => {
  it('is the way to the spec first, then the yes, sent once with the version that was read', async () => {
    const page = await open(['F1'], [act('F1')]);
    expect(page.find('[data-answer="act:yes"]')).toBeNull();
    expect(page.root.textContent).not.toContain('Got it');
    await click(page.root, '[data-answer="act:read"]');
    await settle();
    // What the program says to look at first stands over the document.
    expect(page.find('[data-act-note="F1"]')?.textContent).toContain('a grey box stands there');
    expect(page.find('[data-act-note="F1"]')?.textContent).toContain('Work starts.');
    // A finger that was on its way to "Read the spec" approves nothing.
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    await page.ripen();
    const yes = page.find('[data-answer="act:yes"]');
    expect(yes?.disabled).toBe(false);
    await interact(() => {
      yes?.click();
      yes?.click();
    });
    await settle();
    expect(page.pressed).toEqual([
      { id: 'A10', route: 'answer', body: { etag: 'A10.v3', reply: { type: 'choice', choice: 'approve' } } },
    ]);
    await page.becomes([act('F1', ended('yes'))]);
    expect(page.find('[data-dock-act]')?.textContent).toContain('✓ Approved');
    expect(page.find('[data-answer="act:yes"]')).toBeNull();
  });
  it('the yes waits for the end of the text, and says so', async () => {
    far = true;
    const page = await open(['F1'], [act('F1')]);
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const yes = () => page.find('[data-answer="act:yes"]');
    expect([yes()?.textContent, yes()?.disabled]).toEqual(['Read to the end first', true]);
    // A mere re-read of the item leaves him where he reads.
    const sheet = page.root.querySelector<HTMLElement>('.fy-ask-sheet');
    if (sheet === null) throw new Error('no sheet');
    sheet.scrollTop = 40;
    await page.becomes([act('F1')]);
    expect(sheet.scrollTop).toBe(40);
    far = false;
    await interact(() => {
      for (const tell of [...watched]) tell();
    });
    await page.ripen();
    expect([yes()?.textContent, yes()?.disabled]).toEqual(['Approve the spec', false]);
    // Another question, for another text: it begins at its top, and asks for its own end.
    far = true;
    await page.becomes([act('F1', { id: 'A11', asked: 1 })]);
    await page.ripen();
    expect([yes()?.textContent, yes()?.disabled, sheet.scrollTop]).toEqual(['Read to the end first', true, 0]);
  });
  it('a drawing on its way holds the end back, and the end it pushed out of sight was only a blink', async () => {
    far = true;
    const page = await open(['F1'], [act('F1')], {
      text: (
        <div {...{ [DRAWING_PLACE_ATTRIBUTE]: '' }}>
          <figure {...{ [COMING_DRAWING_ATTRIBUTE]: '' }} />
        </div>
      ),
    });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const says = () => page.find('[data-answer="act:yes"]')?.textContent;
    const look = async (inSight: boolean) =>
      await interact(() => {
        far = !inSight;
        for (const tell of [...watched]) tell();
      });
    /** So many looks go by; answers whether anything still looks. */
    const pass = async (looksGone: number) => {
      for (let gone = 0; gone < looksGone; gone += 1)
        await interact(() => {
          for (const [handle, run] of [...stays]) {
            clearTimeout(handle as never);
            run();
          }
        });
      await page.ripen();
      return stays.size > 0;
    };
    await look(true);
    expect(await pass(2 * END_LOOKS)).toBe(true);
    expect(says(), 'the drawing is not there yet').toBe('Read to the end first');
    // It comes, and pushes the end down.
    await interact(() => page.find(`[${COMING_DRAWING_ATTRIBUTE}]`)?.removeAttribute(COMING_DRAWING_ATTRIBUTE));
    expect(await pass(END_LOOKS - 1), 'the end stays for a whole new moment').toBe(true);
    await look(false);
    expect(await pass(END_LOOKS), 'nothing looks any more').toBe(false);
    expect(says()).toBe('Read to the end first');
    await look(true);
    expect(says(), 'not at the first sight of it').toBe('Read to the end first');
    await pass(END_LOOKS - 1);
    expect(says()).toBe('Read to the end first');
    await pass(1);
    expect(says()).toBe('Approve the spec');
  });
  it('the end in sight is not enough while the last line before it is not: it is asked until it is', async () => {
    far = true;
    const page = await open(['F1'], [act('F1')]);
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const says = () => page.find('[data-answer="act:yes"]')?.textContent;
    const text = page.root.querySelector('.fy-act__end')?.previousElementSibling;
    if (text == null) throw new Error('no text before the end');
    // It has a size, and none of its lines is on the screen.
    text.getBoundingClientRect = () =>
      ({ width: 300, height: 900, top: -900, bottom: 0, left: 0, right: 300 }) as DOMRect;
    await interact(() => {
      far = false;
      for (const tell of [...watched]) tell();
    });
    await page.ripen();
    expect(says()).toBe('Read to the end first');
    text.getBoundingClientRect = () => new DOMRect();
    await interact(() => {
      for (const run of [...stays.values()]) run();
    });
    await page.ripen();
    expect(says()).toBe('Approve the spec');
  });
  it('asks the words of the document for their last line, not the list of pages beside them', async () => {
    far = true;
    const page = await open(['F1'], [act('F1')], {
      text: (
        <>
          <nav>A page far down the list</nav>
          <div className="fy-work-doc__text">
            <p data-words="">One short line.</p>
            <span>3 notes</span>
          </div>
        </>
      ),
    });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const says = () => page.find('[data-answer="act:yes"]')?.textContent;
    const sized = (element: Element | null | undefined, width: number): void => {
      if (element == null) throw new Error('nothing there to give a size');
      element.getBoundingClientRect = () =>
        ({ width, height: 900, top: -900, bottom: 0, left: 0, right: width }) as DOMRect;
    };
    // The view as a whole has a size and no line of it is on the screen; the words themselves are asked first.
    sized(page.root.querySelector('.fy-act__end')?.previousElementSibling, 300);
    sized(page.root.querySelector('[data-words]'), 300);
    const tellAll = async () => {
      await interact(() => {
        far = false;
        for (const tell of [...watched]) tell();
      });
      await page.ripen();
    };
    await tellAll();
    expect(says()).toBe('Read to the end first');
    sized(page.root.querySelector('[data-words]'), 0);
    await tellAll();
    expect(says()).toBe('Approve the spec');
  });
  it('the last line counts from any one look, for the end under a tall view may never stand on the screen beside it', async () => {
    far = true;
    const page = await open(['F1'], [act('F1')], {
      text: (
        <div className="fy-work-doc__text">
          <p data-words="">One short line.</p>
        </div>
      ),
    });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const says = () => page.find('[data-answer="act:yes"]')?.textContent;
    const words = page.root.querySelector('[data-words]');
    if (words === null) throw new Error('no words');
    const goesBy = (height: number): void => {
      words.getBoundingClientRect = () =>
        ({ width: 300, height, top: -900, bottom: 0, left: 0, right: 300 }) as DOMRect;
    };
    const lookOnce = async () =>
      await interact(() => {
        expect(looks.size).toBe(1);
        for (const run of looks.values()) run();
      });
    // A look goes by with the line in sight, and the end is still far below.
    await lookOnce();
    expect(says()).toBe('Read to the end first');
    // Text that came after that look was not seen.
    goesBy(40);
    const tellAll = async () => {
      await interact(() => {
        far = false;
        for (const tell of [...watched]) tell();
      });
      await page.ripen();
    };
    await tellAll();
    expect(says()).toBe('Read to the end first');
    // The line comes into sight once, goes behind the head again, and then the end is reached.
    words.getBoundingClientRect = () => ({ width: 0, height: 40, top: 0, bottom: 40, left: 0, right: 0 }) as DOMRect;
    far = true;
    await interact(() => {
      for (const tell of [...watched]) tell();
    });
    await lookOnce();
    goesBy(40);
    expect(says()).toBe('Read to the end first');
    await tellAll();
    expect(says()).toBe('Approve the spec');
  });
  it('a text read to its end before asks for no second reading, and the first reading is told to the board', async () => {
    far = true;
    const before = await open(['F1'], [act('F1')], { says: { read: true } });
    await click(before.root, '[data-answer="act:read"]');
    await before.ripen();
    const yes = before.find('[data-answer="act:yes"]');
    expect([yes?.textContent, yes?.disabled]).toEqual(['Approve the spec', false]);
    await mounted?.unmount();
    const ends: string[] = [];
    const now = await open(['F1'], [act('F1')], { says: { read: false, onEnd: () => void ends.push('end') } });
    await click(now.root, '[data-answer="act:read"]');
    await now.ripen();
    expect([now.find('[data-answer="act:yes"]')?.textContent, ends.length]).toEqual(['Read to the end first', 0]);
    await interact(() => {
      far = false;
      for (const tell of [...watched]) tell();
    });
    await now.ripen();
    expect([now.find('[data-answer="act:yes"]')?.textContent, ends.length]).toEqual(['Approve the spec', 1]);
  });
  it('the Board has not heard yet which question asks: the yes stands here all the same, and nothing leads away', async () => {
    const page = await open(['F1'], [act('F1')], { says: { asks: undefined } });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    expect(page.root.textContent).toContain('Look first: a grey box stands there.');
    expect(page.root.textContent).not.toContain('on the page of');
    await click(page.root, '[data-answer="act:yes"]');
    await settle();
    expect(page.pressed.map(each => each.id)).toEqual(['A10']);
  });
  it('the yes stays off while what to look at first could not be read', async () => {
    const page = await open(['F1'], [act('F1')], { note: 'fails' });
    await click(page.root, '[data-answer="act:read"]');
    await settle();
    await page.ripen();
    expect(page.find('[data-act-note-failed]')).not.toBeNull();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
  });
  it('says no at once, without the spec', async () => {
    const page = await open(['F1'], [act('F1')]);
    await click(page.root, '[data-answer="act:no"]');
    await settle();
    expect(page.pressed.map(each => (each.body as { reply: { choice: string } }).reply.choice)).toEqual(['not-now']);
  });
  it('a refusal, and an answer nobody knows, are said beside the button; nothing is sent again by itself', async () => {
    const page = await open(['F1'], [act('F1')]);
    const line = () => page.find('[data-act-line="F1"]')?.textContent ?? '';
    for (const [error, words] of [
      [Object.assign(new Error('x'), { status: 409, code: 'ask_changed' }), 'It changed while you read it'],
      [Object.assign(new Error('Only a paired device may.'), { status: 403, code: 'no' }), 'Only a paired device may.'],
      [new Error('the line is down'), 'nobody knows whether it arrived'],
    ] as const) {
      page.refuseWith(error);
      await click(page.root, '[data-answer="act:no"]');
      await settle();
      expect(line()).toContain(words);
    }
    expect(page.pressed).toHaveLength(3);
  });
  it('another version on the screen than the one asked about takes no yes', async () => {
    const page = await open(['F1'], [act('F1')], { says: { newest: 2 } });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    expect(page.find('[data-act-line="F1"]')?.textContent).toContain('is being rewritten');
  });
  it('the version he is asked about came while he read the one before: the yes says which to read', async () => {
    const page = await open(['F1'], [act('F1', { version: 2 })], { says: { newest: 2 } });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    const yes = page.find('[data-answer="act:yes"]');
    expect([yes?.textContent, yes?.disabled]).toEqual(['Read version 2 first', true]);
  });
  it('its owner takes no yes now: the button is off and says so', async () => {
    const page = await open(['F1'], [act('F1')], { says: { canApprove: false } });
    await click(page.root, '[data-answer="act:read"]');
    await page.ripen();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    expect(page.find('[data-act-line="F1"]')?.textContent).toContain('takes no yes');
  });
  it('rests while the ferret reads what was written; one press brings the button back', async () => {
    const page = await open(['F1'], [act('F1', { state: 'resting' })]);
    expect(page.find('[data-act-rests="F1"]')?.textContent).toContain('Your ferret reads it first');
    expect(page.find('[data-answer="act:yes"]')).toBeNull();
    await click(page.root, '[data-act-show]');
    await settle();
    expect(page.pressed).toEqual([{ id: 'A10', route: 'show', body: {} }]);
  });
});

describe('several acts: each in its own tab', () => {
  it('the list ticks itself and leads to each; the bottom has no button', async () => {
    const page = await open(
      ['F1', 'F2', 'F3'],
      [act('F1', ended('yes')), act('F2'), act('F3', ended('other', 'Change it: smaller'))],
    );
    expect(page.find('[data-dock-act]')).toBeNull();
    expect(page.find('[data-acts-to-list]')?.textContent).toContain('To do: 1 to read and approve');
    await click(page.root, '[data-acts-to-list]');
    await settle();
    const rows = [...page.root.querySelectorAll('[data-act-row]')];
    expect(rows.map(each => [each.getAttribute('data-act-row'), each.hasAttribute('data-done')])).toEqual([
      ['F1', true],
      ['F2', false],
      ['F3', true],
    ]);
    // Only a yes has a tick.
    expect(rows.map(each => each.querySelector('[data-on]') !== null)).toEqual([true, false, false]);
    expect(rows[2]?.textContent).toContain('Change it: smaller');
    await click(page.root, '[data-act-row="F2"] button');
    await page.ripen();
    await click(page.root, '[data-act="F2"] [data-act-yes]');
    await settle();
    expect(page.pressed.map(each => each.id)).toEqual(['A20']);
    await page.tab('The work of F1');
    expect(page.find('[data-act="F1"]')?.textContent).toBe('✓ Approved');
  });
  it('a device that may not answer reads each and has no button, alone or among several', async () => {
    const several = await open(['F1', 'F2'], [act('F1'), act('F2', { state: 'resting' })], { mayNot: true });
    await several.tab('The work of F1');
    expect(several.root.querySelectorAll('[data-act-yes], [data-act-no]')).toHaveLength(0);
    expect(several.find('[data-board-view]')?.textContent).toContain('The spec of F1');
    await several.tab('The work of F2');
    expect(several.find('[data-act-rests="F2"]')).not.toBeNull();
    expect(several.find('[data-act-show]')).toBeNull();
    await mounted?.unmount();
    const alone = await open(['F1'], [act('F1')], { mayNot: true });
    expect([...alone.root.querySelectorAll('[data-answer]')].map(each => each.getAttribute('data-answer'))).toEqual([
      'act:read',
    ]);
    await click(alone.root, '[data-answer="act:read"]');
    await alone.ripen();
    expect(alone.root.querySelectorAll('[data-answer]')).toHaveLength(0);
    expect(alone.find('[data-ask-may-not]')).not.toBeNull();
    expect([...several.pressed, ...alone.pressed]).toEqual([]);
  });
  it('No, and the button that rests, stand in the tab too', async () => {
    const page = await open(['F1', 'F2'], [act('F1'), act('F2', { state: 'resting' })]);
    await page.tab('The work of F1');
    await click(page.root, '[data-act="F1"] [data-act-no]');
    await settle();
    await page.tab('The work of F2');
    await click(page.root, '[data-act="F2"] [data-act-show]');
    await settle();
    expect(page.pressed.map(each => [each.id, each.route])).toEqual([
      ['A10', 'answer'],
      ['A20', 'show'],
    ]);
  });
  it('an item with a question of its own keeps its answers at the bottom', async () => {
    const page = await open(['F1'], [act('F1')], { action: CHOICE });
    expect(page.find('[data-dock-act]')).toBeNull();
    expect(page.find('[data-answer="red"]')).not.toBeNull();
    // His answer to that question is no yes to the plan: the first line of "Now" names the plan, and a press opens it.
    const line = page.find('[data-item-pane="item:now"]')?.firstElementChild;
    expect(line?.hasAttribute('data-acts-to-list')).toBe(true);
    expect(line?.textContent).toBe('Also waiting for your yes: The work of F1 →');
    await click(page.root, '[data-acts-to-list]');
    await page.ripen();
    expect(page.find('[data-act="F1"] [data-act-yes]')).not.toBeNull();
  });
  it('beside a question of its own, two that wait lead to the list, and one that rests asks for no yes', async () => {
    const two = await open(['F1', 'F2'], [act('F1'), act('F2')], { action: CHOICE });
    expect(two.find('[data-acts-to-list]')?.textContent).toBe('To do: 2 to read and approve →');
    await mounted?.unmount();
    const rests = await open(['F1'], [act('F1', { state: 'resting' })], { action: CHOICE });
    expect(rests.find('[data-acts-to-list]')?.textContent).toBe('To do: 1 to read and approve →');
  });
  it('its ferret writes the item again and the tab of the spec has another name: who reads it stays there', async () => {
    const page = await open(['F1'], [act('F1')], { action: CHOICE });
    await click(page.root, '[data-acts-to-list]');
    const renamed = (id: string, task: string) => ({
      page: {
        v: 1,
        type: 'choice',
        overview: [{ label: 'You wanted', text: 'A quick page' }],
        leftOut: [],
        tabs: [{ id, fromWork: 'spec', task }],
        ticks: { round: 1, done: {} },
      },
    });
    await page.becomes([act('F1')], renamed('the-plan', 'F1'));
    await page.ripen();
    expect(page.find('[data-act="F1"] [data-act-yes]')).not.toBeNull();
    // Another task's spec is not what they read: the page opens where it begins.
    await page.becomes([act('F1', ended('yes'))], renamed('other', 'F2'));
    expect(page.find('[data-item-tab][aria-selected="true"]')?.textContent).toBe('Now');
  });
  it('what stands in "Now" stays the very same when the last one is approved, so nothing typed there is lost', async () => {
    const page = await open(['F1'], [act('F1')], { action: CHOICE });
    const words = page.find('[data-item-pane="item:now"]')?.lastElementChild;
    expect(words?.hasAttribute('data-acts-to-list')).toBe(false);
    await page.becomes([act('F1', ended('yes'))]);
    expect(page.find('[data-acts-to-list]')).toBeNull();
    expect(page.find('[data-item-pane="item:now"]')?.firstElementChild).toBe(words as never);
  });
});

it('a question that rests and stands alone has no Approve: its page says why and gives the button back', async () => {
  const page = await open([], [], { action: CHOICE, over: { rests: true } });
  expect(page.find('[data-answer="red"]')).toBeNull();
  expect(page.find('[data-act-rests]')?.textContent).toContain('Your ferret reads it first');
  await click(page.root, '[data-act-show]');
  await settle();
  expect(page.pressed).toEqual([{ id: 'A9', route: 'show', body: {} }]);
});

it('its own address leads to the item it stands on, while it waits', async () => {
  const went: string[] = [];
  const onItem = (row: { readonly id: string }): void => void went.push(row.id);
  await open([], [], { action: CHOICE, over: { on: 'A3' }, onItem });
  expect(went).toEqual(['A3']);
  await mounted?.unmount();
  mounted = null;
  await open([], [], { action: CHOICE, over: { on: 'A3', state: 'answered' }, onItem });
  expect(went).toEqual(['A3']);
});

it('an item without an act is drawn as it was', async () => {
  const page = await open([], []);
  expect(page.find('[data-dock-act]')).toBeNull();
  expect(page.find('[data-answer="got-it"]')).not.toBeNull();
});

const NONE_LOCKED: readonly string[] = [];
/** The page is closed, and the next one opens as anew. */
const leave = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = null;
};

describe('a Request on an item', () => {
  let answered: string[] = [];
  /** A test holds the answer back: what a merge does for seconds. */
  let slow: (() => void)[] | undefined;
  /** The card goes while its yes is on its way. */
  let only: 'yes' | undefined;
  let daemon = '';
  /** The page's clock, which a test moves on. */
  let ahead = 0;
  let clock: { mockRestore(): void } | undefined;
  /** The card's own watch over where its buttons stand, and the slow reads: nothing a row expects hangs on them, and a full server would let them tick. */
  let watch: { mockRestore(): void } | undefined;
  beforeEach(() => {
    const later = globalThis.setTimeout;
    watch = spyOn(globalThis, 'setInterval').mockImplementation((() => later(() => undefined, 0)) as never);
    const real = performance.now.bind(performance);
    ahead = 0;
    clock = spyOn(performance, 'now').mockImplementation(() => real() + ahead);
    answered = [];
    slow = undefined;
    only = undefined;
    STOOD_STILL.ms = 0;
    forgetStoodPress();
  });
  afterEach(() => {
    STOOD_STILL.ms = 500;
    clock?.mockRestore();
    watch?.mockRestore();
    publishRequestFeed(daemon, undefined);
  });
  const card = (ask: string): RequestCard => ({
    key: ask,
    ask,
    pending: true,
    anywhere: true,
    raisedAt: '2026-12-09T10:00:00.000Z',
    version: '1',
    title: `Tal wants to push ${ask}`,
    render: ({ onDone }) => (
      <>
        <p data-card-words="">What goes out with {ask}.</p>
        <RequestButtons>
          <button
            data-allow={ask}
            onClick={() => {
              answered.push(ask);
              if (slow === undefined) onDone(only);
              else slow.push(onDone);
            }}
            type="button"
          >
            Allow once
          </button>
        </RequestButtons>
      </>
    ),
  });
  const waits = (id: string) => ({ id, state: 'open' });

  const over = (id: string, said = 'yes') => ({
    id,
    state: 'ended',
    ended: { said, at: '2026-12-09T23:14:00.000Z', by: 'device:phone' },
  });
  const requestItem = (requests: readonly { readonly id: string }[]) => ({
    page: {
      v: 1,
      type: 'got-it',
      overview: [{ label: 'You wanted', text: 'A quick page' }],
      leftOut: [],
      tabs: requests.map(each => ({ id: each.id.toLowerCase(), fromRequest: each.id })),
      ticks: { round: 1, done: {} },
    },
    requests,
  });
  const show = async (
    requests: readonly { readonly id: string }[],
    hung: readonly unknown[] = [],
    more: Parameters<typeof open>[2] = {},
  ) => {
    const page = await open([], hung, { over: requestItem(requests), ...more });
    daemon = page.daemon;
    const list = async (cards: readonly RequestCard[]) => {
      await interact(() => publishRequestFeed(daemon, { cards, reading: 0, failed: 0, read: () => undefined }));
      await settle();
    };
    await list(requests.map(each => card(each.id)));
    return {
      ...page,
      list,
      /** The record says so, and nobody told this page. */
      silently: (now: readonly { readonly id: string }[]) => page.quietly([], requestItem(now)),
      /** The machine's record says so now. */
      stands: async (now: readonly { readonly id: string }[], over: object = {}) =>
        await page.becomes([], { ...requestItem(now), ...over }),
    };
  };

  it('answered on the item itself: the one press is for the item too, once the record has it; in the window: its Got it waits for him', async () => {
    const page = await show([waits('A12')]);
    await click(page.root, '[data-dock-request] [data-allow]');
    expect(page.pressed).toEqual([]);
    await page.stands([over('A12')]);
    expect(page.pressed.map(each => [each.id, (each.body as { reply: object }).reply])).toEqual([
      ['A9', { type: 'got-it' }],
    ]);
    await leave();
    const other = await show([waits('A12')]);
    await other.stands([over('A12', 'late')]);
    expect(other.pressed).toEqual([]);
    expect(other.find('[data-answer]')?.textContent).toContain('Got it');
  });

  it('a merge that was on its way when its card went is his Got it only if the record says yes: with a no, or no end at all, the item stays', async () => {
    only = 'yes';
    const page = await show([waits('A12')]);
    await click(page.root, '[data-dock-request] [data-allow]');
    await page.stands([waits('A12')]);
    expect(page.pressed).toEqual([]);
    await page.stands([over('A12', 'no')]);
    expect(page.pressed).toEqual([]);
    expect(page.find('[data-answer]')?.textContent).toContain('Got it');
    await leave();
    const merged = await show([waits('A12')]);
    await click(merged.root, '[data-dock-request] [data-allow]');
    await merged.stands([over('A12')]);
    expect(merged.pressed).toHaveLength(1);
  });

  it('the ferret wrote the item again before the page read it, or another Request ran out after his press: no Got it goes out by itself', async () => {
    const page = await show([waits('A12')]);
    await click(page.root, '[data-dock-request] [data-allow]');
    await page.stands([over('A12')], { etag: 'A9.v2' });
    expect(page.pressed).toEqual([]);
    expect(page.find('[data-answer]')?.textContent).toContain('Got it');
    await leave();
    // The same with an answer that takes its time: the words at the PRESS count, not the ones that stand there when it is done.
    slow = [];
    const merge = await show([waits('A12')]);
    await click(merge.root, '[data-dock-request] [data-allow]');
    await merge.stands([waits('A12')], { etag: 'A9.v2' });
    await interact(() => slow?.at(-1)?.());
    await merge.stands([over('A12')], { etag: 'A9.v2' });
    expect(merge.pressed).toEqual([]);
    slow = undefined;
    await leave();
    const two = await show([waits('A12'), waits('A13')]);
    await two.tab('To do');
    await click(two.root, '[data-request-line="A12"] button');
    await settle();
    await click(two.root, '[data-item-request="A12"] [data-allow="A12"]');
    await two.stands([over('A12'), waits('A13')]);
    const later = over('A13', 'late');
    await two.stands([over('A12'), { ...later, ended: { ...later.ended, at: '2026-12-10T01:00:00.000Z' } }]);
    expect([answered, two.pressed]).toEqual([['A12', 'A12', 'A12'], []]);
  });

  it('the words changed right before his press, also while the finger was down: the answer goes, the item stays for him; once they stood a while, one press is for both', async () => {
    const page = await show([waits('A12')]);
    await page.stands([waits('A12')], { etag: 'A9.v2' });
    await click(page.root, '[data-dock-request] [data-allow]');
    expect(answered).toEqual(['A12']);
    await page.stands([over('A12')], { etag: 'A9.v2' });
    expect(page.pressed).toEqual([]);
    expect(page.find('[data-answer]')?.textContent).toContain('Got it');
    await leave();
    const read = await show([waits('A12')]);
    await read.stands([waits('A12')], { etag: 'A9.v2' });
    ahead += 5_000;
    await click(read.root, '[data-dock-request] [data-allow]');
    await read.stands([over('A12')], { etag: 'A9.v2' });
    expect(read.pressed).toHaveLength(1);
  });

  it('a press that did not go through right after the words changed settles nothing: the next one counts by its own time', async () => {
    slow = [];
    const page = await show([waits('A12')]);
    await page.stands([waits('A12')], { etag: 'A9.v2' });
    // The passkey was put off: the press came to nothing, and the card stands as it was.
    await click(page.root, '[data-dock-request] [data-allow]');
    ahead += 5_000;
    await click(page.root, '[data-dock-request] [data-allow]');
    expect(slow).toHaveLength(2);
    await interact(() => slow?.at(-1)?.());
    await page.stands([over('A12')], { etag: 'A9.v2' });
    expect(page.pressed).toHaveLength(1);
  });

  it('words that came while the page was in the background begin to count when he is back', async () => {
    const page = await show([waits('A12')]);
    let sight = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => sight });
    await page.stands([waits('A12')], { etag: 'A9.v2' });
    ahead += 5_000;
    sight = 'visible';
    await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    await click(page.root, '[data-dock-request] [data-allow]');
    Reflect.deleteProperty(document, 'visibilityState');
    await page.stands([over('A12')], { etag: 'A9.v2' });
    expect([answered, page.pressed]).toEqual([['A12'], []]);
  });

  it('one alone: its card stands under "Now", its own buttons at the bottom, no Got it beside them, no tab of its own', async () => {
    const page = await show([waits('A12')]);
    expect(page.find('[data-item-request="A12"] [data-card-words]')).not.toBeNull();
    expect(page.find('[data-item-request="A12"] [data-allow]')).toBeNull();
    expect(page.root.querySelectorAll('[data-dock-request] [data-allow]')).toHaveLength(1);
    expect(page.find('[data-answer="got-it"]')).toBeNull();
    expect(page.root.textContent).not.toContain('Got it');
    expect(page.root.querySelectorAll('[data-item-tab]')).toHaveLength(0);
    await click(page.root, '[data-dock-request] [data-allow]');
    expect([answered, page.pressed]).toEqual([['A12'], []]);
  });

  it('a card that was not in front of him yet gives the bottom no answer, only the way to it', async () => {
    far = true;
    const page = await show([waits('A12')]);
    expect(page.find('[data-dock-request] [data-allow]')).toBeNull();
    expect(page.find('[data-dock-request] button')?.textContent).toBe('See the request');
  });

  it('answered elsewhere while nobody told this page: the Request left the list, so the item reads itself again and says how it ended', async () => {
    const page = await show([waits('A12')]);
    page.silently([over('A12', 'no')]);
    await page.list([]);
    await settle();
    expect(page.find('[data-item-request="A12"]')?.textContent).toBe(
      `Not allowed · you · ${viewerClock('2026-12-09T23:14:00.000Z')}`,
    );
  });

  it('over: one line from the record in place of the card, and no button', async () => {
    const page = await show([over('A12')]);
    expect(page.find('[data-item-request="A12"]')?.textContent).toBe(
      `Allowed · you · ${viewerClock('2026-12-09T23:14:00.000Z')}`,
    );
    expect(page.find('[data-allow]')).toBeNull();
    expect(page.find('[data-dock-request] button')).toBeNull();
  });

  it('two: each in its own tab with its buttons in the card, none at the bottom, and a list that ticks itself', async () => {
    const page = await show([waits('A12'), over('A13', 'no')]);
    expect(page.find('[data-dock-request]')).toBeNull();
    expect(page.find('[data-allow]')).toBeNull();
    expect(page.find('[data-item-tab="a12"]')?.textContent).toBe('Push A12');
    await page.tab('To do 1');
    expect(page.find('[data-request-line="A12"]')?.textContent).toContain('Read and answer');
    expect(page.find('[data-request-line="A13"]')?.textContent).toContain('Not allowed');
    await click(page.root, '[data-request-line="A12"] button');
    await settle();
    expect(page.root.querySelectorAll('[data-item-request="A12"] [data-allow="A12"]')).toHaveLength(1);
    expect(page.root.textContent).not.toContain('Got it');
  });

  it('beside a spec to approve, or a question of the item itself, it never has the bottom', async () => {
    for (const more of [{ hung: [act('F1')] }, { hung: [], action: CHOICE }]) {
      const page = await show([waits('A12')], more.hung, 'action' in more ? { action: more.action } : {});
      expect(page.find('[data-dock-request]')).toBeNull();
      expect(page.find('[data-item-tab="a12"]')).not.toBeNull();
      await leave();
    }
  });
});
