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
  type ComposerExtras,
  forgetStoodPress,
  publishRequestFeed,
  registerComposerQuoteTarget,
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
beforeEach(() => {
  const { setTimeout: later, clearTimeout: drop } = globalThis;
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    const handle = later(run, ms, ...(rest as []));
    if (ms === 500) halves.set(handle, run);
    return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => {
    halves.delete(handle);
    drop(handle);
  }) as typeof clearTimeout;
  giveBack = () => {
    globalThis.setTimeout = later;
    globalThis.clearTimeout = drop;
    halves.clear();
  };
});
let giveBack = (): void => undefined;
afterEach(() => giveBack());

/** What is watched for stands on the screen at once; `far` holds it below the edge. */
const Real = globalThis.IntersectionObserver;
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
      queueMicrotask(this.tell);
    }
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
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
    /** The answers of an act's question that take words, as the machine says it. */
    readonly wordsWith?: readonly string[];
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
    ...(options.wordsWith === undefined ? {} : { wordsWith: options.wordsWith }),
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
    /** The questions of the acts can be read from now on. */
    heal: () => {
      for (const each of hung as readonly { id: string }[])
        world.daemon.agendas[each.id] = {
          ...question(each.id),
          agenda: { ...question(each.id).agenda, whereWeAre: '**Before you say yes:** It is hard to undo.' },
        };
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
  it('may stand in what the ferret says under "Now", and never in History', async () => {
    const token = '%merge:octo-fake/garden#7';
    const page = await open(['F1'], [act('F1')], {
      boxes: true,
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
  });
});

describe('one act: the bottom button', () => {
  it('is the yes from the start, whatever of the spec was opened, sent once with the version the item names', async () => {
    const page = await open(['F1'], [act('F1')]);
    expect(page.root.textContent).not.toMatch(/Got it|Read the spec|Read to the end/u);
    // A finger that was on its way to something else approves nothing.
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    await page.ripen();
    const yes = page.find('[data-answer="act:yes"]');
    expect([yes?.textContent, yes?.disabled]).toEqual(['Approve the spec', false]);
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
  it('stands under the text with nothing to read to its end, and no words stand over the document', async () => {
    const page = await open(['F1'], [act('F1')]);
    await page.tab('The work of F1');
    expect(page.root.textContent).not.toContain('a grey box stands there');
    expect(page.root.textContent).not.toContain('Work starts.');
    await page.ripen();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(false);
  });
  it('stays after he wrote, and is taken: also where a computer of before says that it rests', async () => {
    const page = await open(['F1'], [act('F1')]);
    await page.becomes([act('F1', { state: 'resting' })], { waiting: 'ferret' });
    await page.ripen();
    expect(page.root.textContent).not.toContain('Your ferret reads it first');
    await click(page.root, '[data-answer="act:yes"]');
    await settle();
    expect(page.pressed.map(({ id, route }) => [id, route])).toEqual([['A10', 'answer']]);
  });
  it('the Board has not heard yet which question asks: the yes stands here all the same, and nothing leads away', async () => {
    const page = await open(['F1'], [act('F1')], { says: { asks: undefined } });
    await page.tab('The work of F1');
    await page.ripen();
    expect(page.root.textContent).not.toContain('on the page of');
    await click(page.root, '[data-answer="act:yes"]');
    await settle();
    expect(page.pressed.map(each => each.id)).toEqual(['A10']);
  });
  it('whether it needs care could not be read: "Now" says so, and the yes stands', async () => {
    const page = await open(['F1'], [act('F1')], { note: 'fails' });
    await page.ripen();
    expect(page.find('[data-item-pane="item:now"] [data-act-care]')?.textContent).toContain('Couldn’t read');
    page.heal();
    await click(page.root, '[data-act-care] button');
    await settle();
    expect(page.find('[data-act-care]')?.textContent).toBe('The work of F1: It is hard to undo.');
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(false);
  });
  const CARE =
    'It waits.\n\n**Before you say yes:** It touches sign-in or security. It changes stored data. It has a step that names no way back. It can spend money. It is hard to undo. The spec makes a decision, in its own words:\n\n- It can spend money twice.';
  const KEPT = 'It touches sign-in or security. It changes stored data. It can spend money. It is hard to undo.';
  it('says first in "Now" what matters most about it, and nothing else of the note', async () => {
    const page = await open(['F1'], [act('F1')], { note: CARE });
    expect(page.find('[data-item-pane="item:now"] [data-act-care="F1"]')?.textContent).toBe(`The work of F1: ${KEPT}`);
    await page.becomes([act('F1', ended('yes'))]);
    expect(page.find('[data-act-care]')).toBeNull();
  });
  it('among several it stands beside the name of its document in "To do", and is gone once that is answered', async () => {
    const page = await open(['F1', 'F2'], [act('F1'), act('F2')], { note: CARE });
    expect(page.find('[data-act-row="F1"] [data-act-care]')?.textContent).toBe(KEPT);
    expect(page.find('[data-item-pane="item:now"] [data-act-care]')).toBeNull();
    await page.becomes([act('F1', ended('yes')), act('F2')]);
    expect(page.find('[data-act-row="F1"] [data-act-care]')).toBeNull();
    expect(page.find('[data-act-row="F2"] [data-act-care]')).not.toBeNull();
  });
  it('the tab of a document holds its own buttons alone while it waits; once it is answered those of the item’s question come, and take no press of the same double tap', async () => {
    const page = await open(['F1'], [act('F1')], { action: CHOICE });
    const own = () => [...page.root.querySelectorAll<HTMLButtonElement>('.fy-ask-foot [data-answer]')];
    expect(own()).toHaveLength(2);
    await page.tab('The work of F1');
    expect(page.find('[data-act="F1"] [data-act-yes]')).not.toBeNull();
    expect(own()).toHaveLength(0);
    await page.becomes([act('F1', ended('yes'))]);
    expect(own().map(each => each.disabled)).toEqual([true, true]);
    own()[0]?.click();
    await settle();
    expect(page.pressed).toEqual([]);
    await page.ripen();
    expect(own().map(each => each.disabled)).toEqual([false, false]);
    await interact(() => own()[0]?.click());
    await settle();
    expect(page.pressed.map(({ id, body }) => [id, (body as { reply: { choice: string } }).reply.choice])).toEqual([
      ['A9', 'red'],
    ]);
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
  it('refused because a newer version came: the page draws that one, and says beside its button why nothing was sent', async () => {
    const page = await open(['F1'], [act('F1')]);
    page.refuseWith(Object.assign(new Error('x'), { status: 409, code: 'ask_changed' }));
    await click(page.root, '[data-answer="act:no"]');
    await page.becomes([act('F1', { id: 'A11', version: 2, asked: 1 })]);
    expect(page.find('[data-act-line="F1"]')?.textContent).toContain('It changed while you read it. Look again');
    page.refuseWith(undefined);
    await click(page.root, '[data-answer="act:no"]');
    await settle();
    expect(page.pressed.map(each => each.id)).toEqual(['A10', 'A11']);
    expect(page.find('[data-act-line="F1"]')).toBeNull();
  });
  it('another version on the screen than the one asked about takes no yes', async () => {
    const page = await open(['F1'], [act('F1')], { says: { newest: 2 } });
    await page.tab('The work of F1');
    await page.ripen();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    expect(page.find('[data-act-line="F1"]')?.textContent).toContain('is being rewritten');
  });
  it('the version he is asked about came while he read the one before: the yes says which to read', async () => {
    const page = await open(['F1'], [act('F1', { version: 2 })], { says: { newest: 2 } });
    await page.tab('The work of F1');
    await page.ripen();
    const yes = page.find('[data-answer="act:yes"]');
    expect([yes?.textContent, yes?.disabled]).toEqual(['Read version 2 first', true]);
  });
  it('its owner takes no yes now: the button is off and says so', async () => {
    const page = await open(['F1'], [act('F1')], { says: { canApprove: false } });
    await page.tab('The work of F1');
    await page.ripen();
    expect(page.find('[data-answer="act:yes"]')?.disabled).toBe(true);
    expect(page.find('[data-act-line="F1"]')?.textContent).toContain('takes no yes');
  });
});

describe('what stands in the message box goes with the press of an act', () => {
  const WORDS = 'but keep the "grey" footer\n> it\'s the one on the shop page';
  const SPEC = ['approve', 'change', 'not-now'];
  let release = (): void => undefined;
  afterEach(() => release());
  /** The item's message box, as Conversation's registers itself: what it holds, and what it sent as a message. */
  const boxOf = (page: Awaited<ReturnType<typeof open>>, draft: string, more?: ComposerExtras) => {
    const box = { draft, more, sent: [] as { readonly words: string; readonly after: number }[] };
    release = registerComposerQuoteTarget({
      daemonId: page.daemon,
      ferretId: 'ferret-1',
      item: 'A9',
      draft: () => box.draft,
      holdsMore: () => box.more !== undefined,
      extras: () => box.more ?? { words: '' },
      clearExtras: () => {
        box.more = undefined;
      },
      messageWith: () => {
        const words = box.draft;
        return () => {
          box.sent.push({ words, after: page.pressed.length });
          box.draft = '';
          box.more = undefined;
        };
      },
      replaceDraft: next => {
        box.draft = next;
      },
    });
    return box;
  };
  const replies = (page: Awaited<ReturnType<typeof open>>) =>
    page.pressed.map(each => (each.body as { readonly reply: object }).reply);
  const yes = async (page: Awaited<ReturnType<typeof open>>) => {
    await page.ripen();
    await click(page.root, '[data-answer="act:yes"]');
    await settle();
  };

  it('in the answer itself where its question takes words: one press, one answer with both, and the box is empty', async () => {
    for (const [button, choice] of [
      ['act:yes', 'approve'],
      ['act:no', 'not-now'],
    ] as const) {
      const page = await open(['F1'], [act('F1')], { wordsWith: SPEC });
      const box = boxOf(page, WORDS);
      await page.ripen();
      await click(page.root, `[data-answer="${button}"]`);
      await settle();
      expect(replies(page)).toEqual([{ type: 'choice', choice, text: WORDS }]);
      expect([box.draft, box.sent]).toEqual(['', []]);
      release();
      await leave();
    }
  });
  it('a design takes them with its yes; its "Not now" has no place for them, so they follow as a message, once', async () => {
    const design = { kind: 'design', title: 'Approve the design: The work of F1' };
    const page = await open([], [act('F1', design)], { wordsWith: ['approve', 'change'] });
    const box = boxOf(page, WORDS);
    await click(page.root, '[data-answer="act:no"]');
    await settle();
    expect(replies(page)).toEqual([{ type: 'choice', choice: 'not-now' }]);
    expect([box.draft, box.sent]).toEqual(['', [{ words: WORDS, after: 1 }]]);
    box.draft = WORDS;
    await yes(page);
    expect(replies(page)[1]).toEqual({ type: 'choice', choice: 'approve', text: WORDS });
    expect([box.draft, box.sent.length]).toEqual(['', 1]);
  });
  it('refused, or nobody knows whether it arrived: the words stand in the box, nothing follows, and the next press takes them', async () => {
    for (const wordsWith of [SPEC, undefined]) {
      const page = await open(['F1'], [act('F1')], wordsWith === undefined ? {} : { wordsWith });
      const box = boxOf(page, WORDS);
      for (const error of [Object.assign(new Error('x'), { status: 409, code: 'ask_changed' }), new Error('no line')]) {
        page.refuseWith(error);
        await yes(page);
        expect([box.draft, box.sent]).toEqual([WORDS, []]);
      }
      page.refuseWith(undefined);
      await yes(page);
      expect(page.pressed).toHaveLength(3);
      expect([box.draft, box.sent.length]).toEqual(['', wordsWith === undefined ? 1 : 0]);
      release();
      await leave();
    }
  });
  it('a file, words too long for an answer, or a question that cannot be read: the yes goes, and all of it follows as a message', async () => {
    const long = 'a'.repeat(2_049);
    for (const [draft, more, note] of [
      [WORDS, { words: '%attachment:a1' }, undefined],
      ['', { words: '%attachment:a1' }, undefined],
      [long, undefined, undefined],
      [WORDS, undefined, 'fails'],
    ] as const) {
      const page = await open(['F1'], [act('F1')], { wordsWith: SPEC, ...(note === undefined ? {} : { note }) });
      const box = boxOf(page, draft, more);
      await yes(page);
      expect(replies(page)).toEqual([{ type: 'choice', choice: 'approve' }]);
      expect([box.draft, box.more, box.sent]).toEqual(['', undefined, [{ words: draft, after: 1 }]]);
      release();
      await leave();
    }
  });
  it('the page is left right after the press: the answer holds the words all the same', async () => {
    const page = await open(['F1'], [act('F1')], { wordsWith: SPEC });
    boxOf(page, WORDS);
    await page.ripen();
    await interact(async () => {
      page.find('[data-answer="act:yes"]')?.click();
      release();
      await mounted?.unmount();
      mounted = null;
    });
    await settle();
    expect(replies(page)).toEqual([{ type: 'choice', choice: 'approve', text: WORDS }]);
  });
  it('a file that is still on its way holds the press and says so', async () => {
    const page = await open(['F1'], [act('F1')], { wordsWith: SPEC });
    const box = boxOf(page, WORDS, { wait: 'The file is still on its way.' });
    await yes(page);
    expect(page.pressed).toEqual([]);
    expect(page.find('[data-act-line="F1"]')?.textContent).toBe('The file is still on its way.');
    expect(box.draft).toBe(WORDS);
  });
  it('with several, they go once, with the one that is pressed first', async () => {
    const page = await open(['F1', 'F2'], [act('F1'), act('F2')], { wordsWith: SPEC });
    const box = boxOf(page, WORDS);
    for (const thing of ['F1', 'F2']) {
      await page.tab(`The work of ${thing}`);
      await page.ripen();
      await click(page.root, `[data-act="${thing}"] [data-act-yes]`);
      await settle();
    }
    expect(replies(page)).toEqual([
      { type: 'choice', choice: 'approve', text: WORDS },
      { type: 'choice', choice: 'approve' },
    ]);
    expect([box.draft, box.sent]).toEqual(['', []]);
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
    const several = await open(['F1', 'F2'], [act('F1'), act('F2')], { mayNot: true });
    await several.tab('The work of F1');
    expect(several.root.querySelectorAll('[data-act-yes], [data-act-no]')).toHaveLength(0);
    expect(several.find('[data-board-view]')?.textContent).toContain('The spec of F1');
    await mounted?.unmount();
    const alone = await open(['F1'], [act('F1')], { mayNot: true });
    await alone.ripen();
    expect(alone.root.querySelectorAll('[data-answer]')).toHaveLength(0);
    expect(alone.find('[data-ask-may-not]')).not.toBeNull();
    expect([...several.pressed, ...alone.pressed]).toEqual([]);
  });
  it('No stands in the tab too', async () => {
    const page = await open(['F1', 'F2'], [act('F1'), act('F2')]);
    await page.tab('The work of F1');
    await click(page.root, '[data-act="F1"] [data-act-no]');
    await settle();
    expect(page.pressed.map(each => [each.id, each.route])).toEqual([['A10', 'answer']]);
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
  it('beside a question of its own, two that wait lead to the list', async () => {
    const two = await open(['F1', 'F2'], [act('F1'), act('F2')], { action: CHOICE });
    expect(two.find('[data-acts-to-list]')?.textContent).toBe('To do: 2 to read and approve →');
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

  it('beside ONE document: in its tab stand its own buttons alone, and the document’s come back once it is over, for a press after a pause', async () => {
    STOOD_STILL.ms = 500;
    const CARE = '**Before you say yes:** It can spend money.';
    const page = await show([waits('A12')], [act('F1')], { note: CARE });
    const foot = () => page.find('[data-answer="act:yes"]');
    expect(page.find('[data-item-pane="item:now"] [data-act-care="F1"]')?.textContent).toBe(
      'The work of F1: It can spend money.',
    );
    expect(page.find('[data-acts-to-list]')).not.toBeNull();
    expect(foot()).not.toBeNull();
    await page.ripen();
    await click(page.root, '[data-item-tab="a12"]');
    await settle();
    expect(page.find('[data-allow]')).not.toBeNull();
    expect(foot()).toBeNull();
    await page.becomes([act('F1')], requestItem([over('A12')]));
    expect(foot()?.disabled).toBe(true);
    await page.ripen();
    expect(foot()?.disabled).toBe(false);
  });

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

  it('its buttons stand at the bottom from the start, also when its end was never on the screen', async () => {
    far = true;
    const page = await show([waits('A12')]);
    expect(page.root.textContent).not.toContain('See the request');
    await click(page.root, '[data-dock-request] [data-allow]');
    expect(answered).toEqual(['A12']);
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
