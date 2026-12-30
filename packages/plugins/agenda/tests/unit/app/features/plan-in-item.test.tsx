/**
 * THE YES TO A PLAN, IN ITS ITEM: the whole plan stands as the first tab (drawn by the Board, else the item's own copy of the very version asked
 * about), and Approve on the item is the approval. A plan that was rewritten meanwhile cannot be approved, and the page leads to the new text.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { forgetStoodPress, noteRequestPress, STOOD_STILL } from '@ferretry/app';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  RouterProvider,
  ShellContext,
  WithViewPlace,
} from '@ferretry/app/testing';
import { useEffect } from 'react';
import {
  type AgendaItemWorkSlotProps,
  isAgendaItemWorkSlotProps,
  type SpecSeen,
  type TaskDocumentNamed,
} from '../../../../contract/slots.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import type { AskRow } from '../../../../contract/index.ts';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { click, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();
let mounted: Mounted | null = null;
const stoodStill = STOOD_STILL.ms;
// The yes of a plan rests like every yes (it stood still, and a second after a press); the rest is short here, and a row waits it out like a person.
beforeEach(() => {
  STOOD_STILL.ms = 20;
  forgetStoodPress();
});
afterEach(async () => {
  STOOD_STILL.ms = stoodStill;
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});
/** The time a person rests before pressing a yes: two short waits (a real wait over 50 ms is refused here), each less than that. */
const rest = async (): Promise<void> => {
  for (let step = 0; step < 2; step += 1)
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 30)));
};

const OPTIONS = [
  { id: 'approve', label: 'Approve' },
  { id: 'change', label: 'Change it' },
  { id: 'not-now', label: 'Not now' },
];
const ACTION = { type: 'choice', options: OPTIONS, recommended: 'approve', why: 'It is what you want.' };
const COPY = [
  { id: 'plan', title: 'Plan', body: 'Paint the shed green.' },
  { id: 'plan-2', title: 'Plan, part 2', body: 'Then the fence.' },
];
const roundOf = (tabs: readonly unknown[], over: Record<string, unknown> = {}) => ({
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  agenda: {
    title: 'Approve the spec: The shed',
    premise: 'The plan for the shed.',
    context: '',
    whereWeAre: 'It waits.',
    links: { tasks: ['F12'], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Work starts.' }],
  },
  action: ACTION,
  page: {
    v: 1,
    type: 'choice',
    need: 'Say whether this is what you want.',
    leftOut: [],
    tabs,
    ticks: { round: 1, done: {} },
  },
  ...over,
});

/** A page of ours for one address, under the name its author gave it. */
const OURS = 'https://github.com/octo/demo/pull/9';
const PAGES = {
  claims: (href: string) => href === OURS,
  version: () => 1,
  find: () => ({ name: 'Pull request octo/demo#9', to: '/p', here: () => false, label: () => '#9 The gate' }),
  watch: () => () => undefined,
};

/** The newer item is looked for on a timer of no length: the page has to live through it. */
const settle = async (): Promise<void> => {
  await spin();
  await interact(async () => await new Promise(resolve => setTimeout(resolve, 5)));
  await spin();
};

const open = async (
  options: {
    readonly says?: SpecSeen | null | 'nothing';
    readonly panel?: boolean;
    readonly tabs?: readonly unknown[];
    readonly closed?: boolean;
    readonly next?: boolean;
    /** The Board's own item for the yes to version 4 is open, as A10. */
    readonly asking?: boolean;
    /** The links of the item, when it is not about F12 alone. */
    readonly premise?: string;
    readonly links?: { readonly tasks: readonly string[]; readonly artifacts: readonly unknown[] };
    /** The plan of another task waits too, as A11. */
    readonly other?: boolean;
    readonly key?: string;
    /** The documents the Board says the task has. */
    readonly documents?: readonly TaskDocumentNamed[];
    /** The page is left as it opened, on "Now"; else the tab of the document is opened, as a person does to read it. */
    readonly stays?: boolean;
    /** What the round asks, when it is not the plain choice. */
    readonly round?: Record<string, unknown>;
    /** Another item than the Board's yes to a plan. */
    readonly over?: Record<string, unknown>;
  } = {},
) => {
  const world = askWorld();
  const item = {
    type: 'agenda',
    from: undefined,
    about: { kind: 'machine' },
    raisedBy: 'daemon',
    raiser: 'board',
    raiseKey: options.key ?? 'board.spec:F12:v4',
  } as const;
  world.daemon.asks.A9 = full(9, {
    ...item,
    ...options.over,
    ...(options.closed === true ? { state: 'dismissed', closeReason: 'superseded' } : {}),
  } as never);
  world.daemon.agendas.A9 = roundOf(
    options.tabs ?? COPY,
    options.closed === true ? { state: 'dismissed', closedAs: 'superseded' } : (options.round ?? {}),
  );
  if (options.next === true) {
    const { raiseKey: _key, ...listed } = item;
    world.daemon.pages[''] = page([row(10, listed as never)]);
    world.daemon.asks.A10 = full(10, { ...item, raiseKey: 'board.spec:F12:v5' } as never);
    world.daemon.agendas.A10 = roundOf(options.tabs ?? COPY, { id: 'A10' });
  }
  if (options.links !== undefined)
    Object.assign((world.daemon.agendas.A9 as { agenda: Record<string, unknown> }).agenda, {
      links: options.links,
      ...(options.premise === undefined ? {} : { premise: options.premise }),
    });
  if (options.asking === true) {
    const { raiseKey, ...listed } = item;
    world.daemon.pages[''] = page([row(10, { ...listed, title: 'Approve the spec: The shed' } as never)]);
    world.daemon.asks.A10 = full(10, { ...item, raiseKey } as never);
  }
  if (options.other === true) {
    world.daemon.asks.A11 = full(11, {
      ...item,
      raiseKey: `board.${options.key?.includes('design') === true ? 'design' : 'spec'}:F13:v1`,
    } as never);
    world.daemon.agendas.A11 = roundOf(options.tabs ?? COPY, { id: 'A11' });
  }
  const table = tableOf(world);
  const given: AgendaItemWorkSlotProps[] = [];
  let tell: ((seen: SpecSeen | null) => void) | undefined;
  let hear: AgendaItemWorkSlotProps['onDocuments'];
  /** The Board's answer to "which documents has this task": it draws nothing. */
  const Documents = ({ slot }: { readonly slot: AgendaItemWorkSlotProps }) => {
    hear = slot.onDocuments;
    useEffect(() => slot.onDocuments?.(options.documents ?? []), [slot.onDocuments]);
    return null;
  };
  const Panel = (props: Record<string, unknown>) =>
    isAgendaItemWorkSlotProps(props) && props.kind === 'documents' ? <Documents slot={props} /> : <Shown {...props} />;
  const Shown = (props: Record<string, unknown>) => {
    const slot = isAgendaItemWorkSlotProps(props) ? props : undefined;
    if (slot !== undefined) {
      given.push(slot);
      tell = slot.onSpec;
    }
    const { says = { task: 'F12', version: 4, newest: 4, canApprove: true, whole: true } } = options;
    // biome-ignore lint/correctness/useExhaustiveDependencies: it says what it shows once, as it opens
    useEffect(() => {
      if (says !== 'nothing') slot?.onSpec?.(says);
    }, []);
    return <div data-board-view="">The Board’s view</div>;
  };
  const shell = {
    runtime: {
      surfaces: [],
      appHook: (_daemon: string, name: string): unknown => (name === 'pulls.own-pages' ? PAGES : undefined),
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({ kind: 'ready', panels: { 'item-work': Panel } }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) =>
        slot === 'agenda.item-work' && options.panel !== false ? [{ plugin: 'board', id: 'item-work', order: 1 }] : [],
    },
  } as never;
  const went: AskRow[] = [];
  const pageOf = (ask: string) => (
    <ShellContext.Provider value={shell}>
      <WithViewPlace
        place={
          {
            daemon: table.runtime.connection.daemonId,
            machine: 'studio',
            online: true,
            authorityOf: () => ({ kind: 'open' }),
          } as never
        }
      >
        <RouterProvider>
          <AskPage ask={ask} onBack={() => {}} onItem={each => went.push(each)} runtime={table.runtime} />
        </RouterProvider>
      </WithViewPlace>
    </ShellContext.Provider>
  );
  const view = await mount(pageOf('A9'));
  mounted = view;
  await settle();
  const root = view.container;
  if (options.stays !== true && options.over === undefined) {
    if (root.querySelector('[data-item-tab="plan"]') !== null) await click(root, '[data-item-tab="plan"]');
    else if (root.querySelector('[data-item-tab="design"]') !== null) await click(root, '[data-item-tab="design"]');
    await settle();
  }
  return {
    root,
    given,
    went,
    /** The same page goes on to another item. */
    goOn: async (ask: string) => {
      await view.render(pageOf(ask));
      await settle();
    },
    tell: async (seen: SpecSeen | null) => {
      await interact(() => tell?.(seen));
      await settle();
    },
    hear: async (documents: readonly TaskDocumentNamed[] | null) => {
      await interact(() => hear?.(documents));
      await settle();
    },
    /** The tabs of the item, in their order; the one that is open is marked. */
    tabs: () =>
      [...root.querySelectorAll('[data-item-tab]')].map(
        each => `${each.getAttribute('aria-selected') === 'true' ? '> ' : ''}${each.textContent}`,
      ),
    /** Where each answer stands: at the `bottom` of the page or in the `item`. An answer that is drawn twice is named twice. */
    stand: () =>
      [...root.querySelectorAll('[data-answer]')].map(
        each =>
          `${each.getAttribute('data-answer')} ${each.closest('.fy-ask-foot, .fy-ask-reply') === null ? 'item' : 'bottom'}`,
      ),
    yes: () => root.querySelector<HTMLButtonElement>('[data-answer="approve"]'),
    change: () => root.querySelector<HTMLButtonElement>('[data-answer="change"]'),
    asked: () => JSON.stringify(world.daemon.asked),
    answers: () => world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer'),
  };
};

describe('the plan in its item', () => {
  it('opens on "Now" with its answers at the bottom: Approve waits for the document, and one press opens it', async () => {
    const { root, tabs, yes, change, stand, answers } = await open({ stays: true });
    expect(tabs()).toEqual(['> Now', 'Spec']);
    expect(stand()).toEqual(['approve bottom', 'change bottom', 'not-now bottom']);
    expect([yes()?.disabled, change()?.disabled]).toEqual([true, false]);
    await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers()).toEqual([]);
    expect(root.querySelector('.fy-ask-foot [data-plan-first]')?.textContent).toContain('Open the spec first');
    await click(root, '[data-plan-open]');
    await settle();
    expect(tabs()).toEqual(['Now', '> Spec']);
    expect(root.querySelector('[data-plan-first]')).toBeNull();
    expect(yes()?.disabled).toBe(false);
    // What was read stays read: back on "Now" the yes can be pressed.
    await click(root, '[data-item-tab="item:now"]');
    await settle();
    expect(yes()?.disabled).toBe(false);
    expect(stand()).toHaveLength(3);
  });

  it('is drawn whole by the Board in its tab, with no button of its own, and one press on Approve is the yes', async () => {
    const { root, given, yes, answers } = await open();
    expect(root.querySelector('[data-board-view]')).not.toBeNull();
    expect(root.textContent).not.toContain('Then the fence.');
    expect(given[0]).toMatchObject({ item: 'A9', task: 'F12', kind: 'spec', approve: 'host' });
    expect(yes()?.disabled).toBe(false);
    await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers()).toHaveLength(1);
    expect(answers()[0]?.body).toEqual({ etag: 'etag-1', reply: { type: 'choice', choice: 'approve' } });
  });

  it('says "Too soon" over the answers for a press that came a moment after another, sends nothing, and the next calm press sends', async () => {
    const { root, yes, answers } = await open();
    const words = (): string => root.querySelector('[data-plan-too-soon]')?.textContent ?? 'no line';
    expect(words()).toBe('');
    await rest();
    // Another yes was pressed just now, anywhere: this one comes under the same finger.
    noteRequestPress();
    await interact(() => yes()?.click());
    await spin();
    expect(answers()).toHaveLength(0);
    expect(words()).toBe('Too soon, not sent. Press again.');
    await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers()).toHaveLength(1);
  });

  it('holds the yes until the text is on the screen; Change it is free all the while', async () => {
    const { yes, change, tell } = await open({ says: 'nothing' });
    expect(yes()?.disabled).toBe(true);
    expect(change()?.disabled).toBe(false);
    await tell({ task: 'F12', version: 4, newest: 4, canApprove: true, whole: true });
    expect(yes()?.disabled).toBe(false);
  });

  it('shows the item’s own copy, whole, where the Board draws nothing or cannot show it', async () => {
    for (const options of [{ panel: false }, { says: null }] as const) {
      const { root, yes } = await open(options);
      expect(root.querySelector('[data-board-view]')).toBeNull();
      expect(root.textContent).toContain('Paint the shed green.');
      await click(root, '[data-item-tab="plan-2"]');
      expect(root.textContent).toContain('Then the fence.');
      expect(yes()?.disabled).toBe(false);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('a newer version takes the yes away and leads to its own item', async () => {
    const { root, yes, tell, went } = await open({ next: true });
    expect(root.querySelector('[data-plan-newer]')).toBeNull();
    await tell({ task: 'F12', version: 4, newest: 5, canApprove: false, whole: true });
    expect(yes()?.disabled).toBe(true);
    expect(root.querySelector('[data-plan-newer]')?.textContent).toContain('This spec was rewritten');
    expect(root.querySelector('[data-plan-open-newer]')?.textContent).toBe('Read version 5');
    await click(root, '[data-plan-open-newer]');
    expect(went.map(each => String(each.id))).toEqual(['A10']);
  });

  it('an item that was closed for a newer version leads there too, and has nothing to press', async () => {
    const { root, yes } = await open({ closed: true, next: true });
    expect(yes()).toBeNull();
    expect(root.querySelector('[data-plan-open-newer]')?.textContent).toBe('Read version 5');
  });

  it('holds the yes until the Board’s view has the whole text on the page', async () => {
    const { yes, change, tell } = await open({
      says: { task: 'F12', version: 4, newest: 4, canApprove: true, whole: false },
    });
    expect(yes()?.disabled).toBe(true);
    expect(change()?.disabled).toBe(false);
    await tell({ task: 'F12', version: 4, newest: 4, canApprove: true, whole: true });
    expect(yes()?.disabled).toBe(false);
  });

  it('looks at the item’s own copy too: one the page would show less of stands as plain code, and that is what the yes is for', async () => {
    const good = await open({ panel: false });
    expect(good.root.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole')).toBe('page');
    expect(good.yes()?.disabled).toBe(false);
    await mounted?.unmount();
    const tabs = [
      { id: 'plan', title: 'Plan', body: 'Paint the shed.\n\n[bed]: https://garden.example/and-dig-it-up' },
    ];
    const short = await open({ panel: false, tabs });
    expect(short.root.querySelector('[data-shown-whole="code"] pre')?.textContent).toContain(
      '[bed]: https://garden.example/and-dig-it-up',
    );
    expect(short.yes()?.disabled).toBe(false);
  });

  it('what to look at before the yes stands in the open page, whole, with no press: at the Board’s view, at the item’s own copy, for a design', async () => {
    const warning = `It waits.\n\n**Before you say yes:** ${'It changes what is stored. '.repeat(12)}It is hard to undo.`;
    /** What a person can see: nothing of a tab that is shut. */
    const seen = (root: HTMLElement): string => {
      const copy = root.cloneNode(true) as HTMLElement;
      for (const shut of copy.querySelectorAll('[hidden]')) shut.remove();
      return copy.textContent ?? '';
    };
    const round = roundOf(COPY);
    const agenda = { ...round.agenda, whereWeAre: warning };
    const three: readonly Parameters<typeof open>[0][] = [
      { documents: [{ kind: 'spec', name: 'Spec' }] },
      { panel: false },
      { key: 'board.design:F12:v2', tabs: [] },
    ];
    for (const options of three) {
      const { root } = await open({ ...options, round: { agenda } });
      expect(root.querySelector('[data-item-pane="item:now"]')?.hasAttribute('hidden')).toBe(true);
      expect(seen(root)).toContain('Before you say yes:');
      expect(seen(root)).toContain('It is hard to undo.');
      expect(root.querySelector('[data-note-before-yes] [data-brief]')).toBeNull();
      await click(root, '[data-item-tab="item:now"]');
      await settle();
      expect(seen(root).split('Before you say yes:')).toHaveLength(2);
      await mounted?.unmount();
    }
  });

  it('opens at its top, where what to look at stands: on coming back to its tab and with a new version; a re-read and any other tab move nothing', async () => {
    for (const options of [{}, { panel: false }, { key: 'board.design:F12:v4', tabs: [] }] as const) {
      const { root, tabs, tell, goOn } = await open({ ...options, next: true });
      const sheet = (): HTMLElement => root.querySelector<HTMLElement>('.fy-ask-sheet') as HTMLElement;
      const plan = tabs().find(each => each.startsWith('> '));
      expect(plan).not.toBe('> Now');
      const own = root.querySelector('[data-item-tab][aria-selected="true"]')?.getAttribute('data-item-tab');
      sheet().scrollTop = 700;
      await tell({ task: 'F12', version: 4, newest: 4, canApprove: true, whole: true });
      expect(sheet().scrollTop).toBe(700);
      await click(root, '[data-item-tab="item:now"]');
      await settle();
      expect(sheet().scrollTop).toBe(700);
      await click(root, `[data-item-tab="${own}"]`);
      await settle();
      expect(tabs()).toContain(plan as string);
      expect(sheet().scrollTop).toBe(0);
      // With cards over the tabs its row of tabs comes right under the head: 300 from the top of the page, less the head's 50.
      const rect =
        (top: number, height = 0) =>
        () =>
          ({ top, height }) as DOMRect;
      (root.querySelector('[role="tablist"]') as HTMLElement).getBoundingClientRect = rect(300);
      (root.querySelector('.fy-ask-head') as HTMLElement).getBoundingClientRect = rect(0, 50);
      await click(root, '[data-item-tab="item:now"]');
      await click(root, `[data-item-tab="${own}"]`);
      await settle();
      expect(sheet().scrollTop).toBe(250);
      sheet().scrollTop = 700;
      await goOn('A10');
      expect(sheet().scrollTop).toBe(0);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('one line over the pinned answers leads back to the note before a yes, and only while its card is out of sight', async () => {
    const round = roundOf(COPY);
    const saying = (whereWeAre: string) => ({ round: { agenda: { ...round.agenda, whereWeAre } } });
    const NOTE = 'It waits.\n\n**Before you say yes:** It is hard to undo.';
    let tell: ((seen: boolean) => void) | undefined;
    const Real = globalThis.IntersectionObserver;
    const RealSize = globalThis.ResizeObserver;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    const margins: (string | undefined)[] = [];
    let live = 0;
    let high = 49;
    const sizes = new Set<() => void>();
    globalThis.IntersectionObserver = class {
      constructor(
        hear: (seen: readonly { readonly isIntersecting: boolean }[]) => void,
        given?: { readonly rootMargin?: string },
      ) {
        margins.push(given?.rootMargin);
        tell = seen => hear([{ isIntersecting: seen }]);
      }
      observe(): void {
        live += 1;
      }
      disconnect(): void {
        live -= 1;
      }
    } as unknown as typeof IntersectionObserver;
    globalThis.ResizeObserver = class {
      private readonly hear: () => void;
      constructor(hear: () => void) {
        this.hear = hear;
      }
      observe(element: Element): void {
        if (element.classList.contains('fy-ask-head')) sizes.add(this.hear);
      }
      unobserve(): void {}
      disconnect(): void {
        sizes.delete(this.hear);
      }
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => high });
    try {
      // The same over a design: Board begins its note with the same words.
      const design = await open({ ...saying(NOTE), key: 'board.design:F12:v2', tabs: [] });
      expect(design.root.querySelector('.fy-ask-foot [data-note-line]')?.textContent).toBe(
        'Before you say yes: read the note at the top',
      );
      await mounted?.unmount();
      const { root } = await open(saying(NOTE));
      // Behind the head nothing is in sight, and a title shown whole makes the head higher.
      expect(margins.at(-1)).toBe('-49px 0px 0px 0px');
      high = 93;
      await interact(() => {
        for (const hear of [...sizes]) hear();
      });
      expect(margins.at(-1)).toBe('-93px 0px 0px 0px');
      expect(live).toBe(1);
      const line = () => root.querySelector<HTMLElement>('.fy-ask-foot [data-note-line]');
      expect(line()?.textContent).toBe('Before you say yes: read the note at the top');
      expect(line()?.dataset.noteLine).toBe('');
      await interact(() => tell?.(true));
      expect(line()?.dataset.noteLine).toBe('in-sight');
      await interact(() => tell?.(false));
      expect(line()?.dataset.noteLine).toBe('');
      const card = root.querySelector<HTMLElement>('[data-note-before-yes]');
      let led = 0;
      if (card !== null)
        card.scrollIntoView = () => {
          led += 1;
        };
      await click(root, '[data-note-line]');
      expect(document.activeElement).toBe(card);
      expect(card?.textContent).toContain('It is hard to undo.');
      expect(led).toBe(1);
      // In "Now" the words stand in the text itself.
      await click(root, '[data-item-tab="item:now"]');
      await settle();
      expect(line()).toBeNull();
      await mounted?.unmount();
      expect(live).toBe(0);
      // Nothing to look at first, or only words of the ferret that sound like it: no line and no room for one.
      for (const words of ['It waits.', '- a line\n- `**Before you say yes:** nothing.`']) {
        const other = await open(saying(words));
        expect(other.root.querySelector('.fy-ask-foot [data-answer]')).not.toBeNull();
        expect(other.root.querySelector('[data-note-line]')).toBeNull();
        await mounted?.unmount();
      }
    } finally {
      globalThis.IntersectionObserver = Real;
      globalThis.ResizeObserver = RealSize;
      if (height !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    }
  });

  it('says how many pages of a long copy were read, and leads to the next; it holds no yes', async () => {
    const { root, yes, goOn } = await open({ panel: false, other: true });
    const line = () => root.querySelector('[data-plan-pages]')?.textContent;
    expect(line()).toBe('You have read 1 of 2 pages of this spec.Read page 2');
    expect(yes()?.disabled).toBe(false);
    await click(root, '[data-plan-next-page]');
    await settle();
    expect(root.textContent).toContain('Then the fence.');
    expect(line()).toBe('You have read 2 of 2 pages of this spec.');
    expect(root.querySelector('[data-plan-next-page]')).toBeNull();
    // The next plan has pages of the same names, and none of them was read.
    await goOn('A11');
    await click(root, '[data-item-tab="plan"]');
    expect(line()).toStartWith('You have read 1 of 2 pages of this spec.');
    await mounted?.unmount();
    const short = await open({ panel: false, tabs: COPY.slice(0, 1) });
    expect(short.root.querySelector('[data-plan-pages]')).toBeNull();
  });

  it('says on another tab that the plan comes first while Approve waits for it, and opens it', async () => {
    const tabs = [...COPY, { id: 'cost', title: 'Cost', body: 'Two pots of paint.' }];
    const { root, yes, tell } = await open({ says: 'nothing', tabs });
    expect(yes()?.disabled).toBe(true);
    expect(root.querySelector('[data-plan-first]')).toBeNull();
    await click(root, '[data-item-tab="cost"]');
    await settle();
    expect(root.querySelector('[data-plan-first]')?.textContent).toContain('Open the spec first');
    await click(root, '[data-plan-open]');
    await settle();
    expect(root.querySelector('[data-board-view]')).not.toBeNull();
    expect(root.querySelector('[data-plan-first]')).toBeNull();
    // Once it was read, no other tab says it any more.
    await tell({ task: 'F12', version: 4, newest: 4, canApprove: true, whole: true });
    await click(root, '[data-item-tab="cost"]');
    await settle();
    expect(yes()?.disabled).toBe(false);
    expect(root.querySelector('[data-plan-first]')).toBeNull();
  });

  it('names a link in a plan by its address, whatever its page is called; a ferret’s own item may say the name', async () => {
    const tabs = [{ id: 'plan', title: 'Plan', body: `Merge ${OURS} first.` }];
    const plan = await open({ panel: false, tabs, over: { from: 'f1' } });
    await click(plan.root, '[data-item-tab="plan"]');
    expect(plan.root.querySelector('[data-item-looked-up]')?.textContent).toContain(`Merge ${OURS} first.`);
    // It is a page of ours there too: only its words stay.
    expect(plan.root.querySelector('[data-item-looked-up] a[data-own-page]')).not.toBeNull();
    await mounted?.unmount();
    const own = await open({
      panel: false,
      tabs,
      over: { from: 'f1', raisedBy: 'agent', raiser: 'f1', raiseKey: undefined },
    });
    await click(own.root, '[data-item-tab="plan"]');
    expect(own.root.querySelector('[data-item-looked-up]')?.textContent).toContain('Merge #9 The gate first.');
  });

  it('a design with no copy and no view cannot be approved unread, and says so', async () => {
    const { root, yes, change } = await open({ key: 'board.design:F12:v2', tabs: [], panel: false });
    expect(yes()?.disabled).toBe(true);
    expect(change()?.disabled).toBe(false);
    expect(root.querySelector('[data-plan-unseen]')?.textContent).toContain('The design can’t be shown here');
    await mounted?.unmount();
    // A view that is there and could not read it stays: it reads again itself, and the yes waits for it.
    const late = await open({ key: 'board.design:F12:v2', tabs: [], says: null });
    expect(late.root.querySelector('[data-board-view]')).not.toBeNull();
    expect(late.root.querySelector('[data-plan-unseen]')).toBeNull();
    expect(late.yes()?.disabled).toBe(true);
    await late.tell({ task: 'F12', version: 2, newest: 2, canApprove: true, whole: true });
    expect(late.yes()?.disabled).toBe(false);
  });

  it('a design is asked of the Board by its own kind, in the first tab', async () => {
    const { root, given, yes } = await open({
      key: 'board.design:F12:v2',
      tabs: [],
      says: { task: 'F12', version: 2, newest: 2, canApprove: true, whole: true },
    });
    expect(given[0]?.kind).toBe('design');
    expect(root.querySelector('[data-board-view]')).not.toBeNull();
    expect(yes()?.disabled).toBe(false);
  });
});

describe('the answers to a document', () => {
  const DESIGN = {
    key: 'board.design:F12:v2',
    tabs: [{ id: 'cost', title: 'Cost', body: 'Two pots of paint.' }],
    says: { task: 'F12', version: 2, newest: 2, canApprove: true, whole: true },
  };
  const every = (where: 'bottom' | 'item') => OPTIONS.map(({ id }) => `${id} ${where}`);

  it('stand at the bottom of the page, once, whatever tab is open and whoever draws the document', async () => {
    for (const options of [DESIGN, {}, { panel: false }]) {
      const { root, stand } = await open({ ...options, stays: true });
      for (const each of [...root.querySelectorAll('[data-item-tab]')].map(tab => tab.getAttribute('data-item-tab'))) {
        await click(root, `[data-item-tab="${each}"]`);
        await settle();
        expect(stand()).toEqual(every('bottom'));
      }
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('are held while the pages are not whole or a newer version is there, and one press is one yes', async () => {
    const { root, yes, change, tell, stand, answers } = await open(DESIGN);
    for (const seen of [
      { task: 'F12', version: 2, newest: 2, canApprove: true, whole: false },
      null,
      { task: 'F12', version: 2, newest: 3, canApprove: false, whole: true },
    ]) {
      await tell(seen);
      expect(yes()?.disabled).toBe(true);
      expect(change()?.disabled).toBe(false);
      expect(stand()).toEqual(every('bottom'));
      await rest();
      await click(root, '[data-answer="approve"]');
      expect(answers()).toEqual([]);
    }
    await tell({ task: 'F12', version: 2, newest: 2, canApprove: true, whole: true });
    expect(yes()?.disabled).toBe(false);
    await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'approve' } },
    ]);
  });

  it('belong to the item that is open: the next one opens on "Now", its yes waits for its own document, and its press is its own', async () => {
    const { root, goOn, tell, tabs, yes, answers } = await open({ ...DESIGN, other: true });
    expect(yes()?.disabled).toBe(false);
    await goOn('A11');
    expect(tabs()[0]).toBe('> Now');
    expect(yes()?.disabled).toBe(true);
    await click(root, '[data-plan-open]');
    await settle();
    await tell({ task: 'F13', version: 1, newest: 1, canApprove: true, whole: true });
    await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers()).toHaveLength(1);
    expect(JSON.stringify(answers()[0])).toContain('A11');
  });

  it('take no second press while one is on its way, on another tab either', async () => {
    const { root, yes, answers } = await open(DESIGN);
    await rest();
    await click(root, '[data-answer="approve"]');
    await click(root, '[data-item-tab="item:now"]');
    expect(yes()?.disabled ?? true).toBe(true);
    if (yes() !== null) await rest();
    await click(root, '[data-answer="approve"]');
    expect(answers()).toHaveLength(1);
  });

  it('have what the press did right over them', async () => {
    const { root } = await open(DESIGN);
    await click(root, '[data-answer="change"]');
    await settle();
    // The words to change stand where the press was, not at the top of the item.
    expect(root.querySelector('.fy-ask-foot .fy-dock-note textarea')).not.toBeNull();
    expect(root.querySelectorAll('textarea')).toHaveLength(1);
  });

  it('stand in the item where the yes wants a word typed first', async () => {
    const typed = await open({
      ...DESIGN,
      round: { request: { yes: [], match: { yes: 'approve', text: 'paint' } } },
    });
    expect(typed.stand()).toEqual(every('item'));
  });
});

describe('the documents of the task an item is about', () => {
  const ALL = [
    { kind: 'from-discovery', name: 'From discovery' },
    { kind: 'discovery', name: 'Discovery' },
    { kind: 'design', name: 'Design' },
    { kind: 'spec', name: 'Spec' },
    { kind: 'plans', name: 'Plans' },
  ] as const;
  /** An item a ferret raised for itself. */
  const OWN = { from: 'f1', raisedBy: 'agent', raiser: 'f1', raiseKey: undefined };
  const WAITS = { task: 'F12', version: 4, newest: 4, canApprove: true, whole: true, asks: 'A10' };
  const COST = { id: 'cost', title: 'Cost', body: 'Two pots of paint.' };

  it('stand as tabs by themselves, in the order they were written; the one the yes is for is open, and there once', async () => {
    const spec = await open({ documents: ALL, tabs: [...COPY, COST] });
    expect(spec.tabs()).toEqual(['Now', 'From discovery', 'Discovery', 'Design', '> Spec', 'Plans', 'Cost']);
    await click(spec.root, '[data-item-tab="work:F12:plans"]');
    await settle();
    expect(spec.given.at(-1)).toMatchObject({ kind: 'plans', task: 'F12' });
    await mounted?.unmount();
    const design = await open({
      key: 'board.design:F12:v2',
      // The plain list of its pages, which the design itself shows.
      tabs: [{ id: 'pages', title: 'Its pages', body: '- Bed 1' }],
      documents: ALL.slice(0, 3),
      says: { task: 'F12', version: 2, newest: 2, canApprove: true, whole: true },
    });
    expect(design.tabs()).toEqual(['Now', 'From discovery', 'Discovery', '> Design']);
    expect(design.yes()?.disabled).toBe(false);
  });

  it('come after the tabs of a ferret’s own item, which stays on the page it is read on when one is heard of later', async () => {
    const { root, tabs, hear } = await open({ over: OWN, tabs: [COST] });
    // It opens on what it asks; the person goes on to its page.
    expect(tabs()).toEqual(['> Now', 'Cost']);
    await click(root, '[data-item-tab="cost"]');
    expect(root.textContent).toContain('Two pots of paint.');
    await hear([ALL[3]]);
    expect(tabs()).toEqual(['Now', '> Cost', 'Spec']);
    // The task went, or the board: its tabs go, and the item stays.
    await hear(null);
    expect(tabs()).toEqual(['Now', '> Cost']);
    expect(root.textContent).toContain('Two pots of paint.');
  });

  it('never stand twice, and a ferret’s own tab of the same name does not take the place of the real one', async () => {
    const { root, tabs, given } = await open({
      over: OWN,
      documents: ALL.slice(2, 4),
      tabs: [
        { id: 'spec', title: 'Spec', body: 'My own words.' },
        { id: 'pages', fromWork: 'design', task: 'F12' },
      ],
    });
    expect(tabs()).toEqual(['> Now', 'Spec', 'Design of F12', 'Spec of F12']);
    await click(root, '[data-item-tab="spec"]');
    expect(root.textContent).toContain('My own words.');
    await click(root, '[data-item-tab="work:F12:spec"]');
    await settle();
    expect(given.at(-1)).toMatchObject({ kind: 'spec', approve: 'host' });
  });

  it('are only read in an item that does not ask for the yes: one line says which does, and opens it', async () => {
    const { root, went, tell, asked } = await open({
      over: OWN,
      documents: [ALL[3]],
      tabs: [],
      asking: true,
      says: WAITS,
    });
    await click(root, '[data-item-tab="work:F12:spec"]');
    // Nothing is read to say so: the Board knows the item.
    expect(asked()).not.toContain('A10');
    expect(root.querySelector('[data-asked-elsewhere]')?.textContent).toContain(
      'Version 4 waits for your yes in ^A10.',
    );
    await click(root, '[data-open-asking]');
    expect(went.map(each => String(each.id))).toEqual(['A10']);
    await tell({ task: 'F12', version: 4, newest: 4, canApprove: false, whole: true });
    expect(root.querySelector('[data-asked-elsewhere]')).toBeNull();
    await mounted?.unmount();
    // The item cannot be read: said there, and the next press tries again.
    const lost = await open({ over: OWN, documents: [ALL[3]], tabs: [], says: WAITS });
    await click(lost.root, '[data-item-tab="work:F12:spec"]');
    await click(lost.root, '[data-open-asking]');
    await settle();
    expect(lost.went).toEqual([]);
    expect(lost.root.querySelector('[data-asked-elsewhere]')?.textContent).toContain('press again');
    await mounted?.unmount();
    const put = await open({ over: OWN, documents: [ALL[3]], tabs: [] });
    await click(put.root, '[data-item-tab="work:F12:spec"]');
    expect(put.root.querySelector('[data-asked-elsewhere]')?.textContent).toContain('on the page of &F12');
    expect(put.root.querySelector('[data-open-asking]')).toBeNull();
  });

  it('are read from the Discovery the task came from, where they are its', async () => {
    const theirs = [ALL[0], { ...ALL[2], task: 'F3' }, ALL[3]];
    const { root, tabs, given } = await open({ documents: theirs, tabs: COPY });
    expect(tabs()).toEqual(['Now', 'From discovery', 'Design', '> Spec']);
    await click(root, '[data-item-tab="work:F3:design"]');
    await settle();
    // To read, not to approve: the yes of this item is for the spec.
    expect(given.at(-1)).toMatchObject({ kind: 'design', task: 'F3', approve: 'host' });
  });

  it('are those of the one task the item names; with several none stands by itself', async () => {
    const links = { tasks: ['F12', 'F13'], artifacts: [] };
    const many = await open({ over: OWN, documents: ALL, tabs: [COST], links });
    expect(many.tabs()).toEqual(['> Now', 'Cost']);
    expect(many.root.querySelector('[data-item-documents]')).toBeNull();
  });

  it('stand in an item that names its task only in its words; one that is not there has no tab and no error', async () => {
    const words = { tasks: [], artifacts: [] };
    const named = await open({ over: OWN, documents: ALL.slice(3), tabs: [COST], links: words, premise: 'For &F12.' });
    expect(named.tabs()).toEqual(['> Now', 'Cost', 'Spec', 'Plans']);
    // A name in a sentence is no yes: the spec is only read here, and the item that asks is one press away.
    await click(named.root, '[data-item-tab="work:F12:spec"]');
    await settle();
    expect(named.given.at(-1)).toMatchObject({ kind: 'spec', task: 'F12', approve: 'host' });
    expect(named.root.querySelector('[data-asked-elsewhere]')?.textContent).toContain('waits for your yes');
    await named.hear(null);
    expect(named.tabs()).toEqual(['> Now', 'Cost']);
    await click(named.root, `[data-item-tab="${COST.id}"]`);
    expect(named.root.textContent).toContain('Two pots of paint.');
    expect(named.root.querySelector('[role="alert"]')).toBeNull();
  });

  it('stand in an old item that has no page of its own', async () => {
    const old = await open({ over: OWN, documents: ALL.slice(3), round: { page: undefined } });
    expect(old.tabs()).toEqual(['> Now', 'Spec', 'Plans']);
  });

  it('are named as before where the Board draws nothing here', async () => {
    const off = await open({
      over: OWN,
      documents: ALL,
      panel: false,
      tabs: [{ id: 'd', fromWork: 'design', task: 'F12' }],
    });
    expect(off.root.querySelector('[data-item-documents]')).toBeNull();
    await click(off.root, '[data-item-tab="d"]');
    expect(off.root.querySelector('[data-item-looked-up]')?.textContent).toContain('See the design of');
  });
});
