/**
 * THE PARTS OF THE NEW ITEM, drawn (plan 5): a to-do with ticks that show at once and go back with a sentence, a long form with its
 * answers under its questions, parts left out that leave no heading, and the three kinds of tab. Made-up words only.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useEffect, useState } from 'react';
import { flushKept } from '../../../../app/hooks/use-kept.ts';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { AgendaRoundRest, roundWords } from '../../../../app/features/agenda/agenda-round.tsx';
import {
  ItemAsk,
  type ItemAskProps,
  ItemParts,
  type ItemPartsProps,
} from '../../../../app/features/agenda/item/item-parts.tsx';
import { ItemOverview } from '../../../../app/features/agenda/item/item-overview.tsx';
import { saidOnce } from '../../../../app/lib/ask-view.ts';
import { itemTop } from '../../../../app/lib/item-cards.ts';
import { type AgendaItemWorkSlotProps, isAgendaItemWorkSlotProps } from '../../../../contract/index.ts';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { DaemonResponseError } from '../../../../app/lib/agenda-call.ts';
import { itemPageOf, type Tick } from '../../../../app/lib/item-page.ts';
import { click, mountShell, Shell, spin, typeInto } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const STEPS = [
  { id: 'water', text: 'Water the ferns', detail: 'Use the green can.' },
  { id: 'prune', text: 'Prune the vine' },
  { id: 'rest', text: 'Rest a while' },
];
const FIELDS = [
  {
    id: 'colour',
    type: 'one',
    label: 'Which colour?',
    options: [{ label: 'Moss' }, { label: 'Plum' }],
    recommended: ['Moss'],
  },
  { id: 'note', type: 'text', label: 'Any note?' },
];

const roundOf = (page: Record<string, unknown>, action: unknown, extra: Record<string, unknown> = {}): AgendaRound =>
  ({
    id: 'A9',
    etag: 'etag-1',
    state: 'open',
    action,
    agenda: {
      premise: 'The garden needs a few chores.',
      whereWeAre: 'Two chores are left.',
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'Then it is done.' }],
    },
    page,
    ...extra,
  }) as unknown as AgendaRound;

const todoPage = (over: Record<string, unknown> = {}) => ({
  type: 'todo',
  need: 'Do the three chores. Take your time.',
  leftOut: [],
  tabs: [],
  steps: STEPS,
  ticks: { round: 1, done: {} },
  ...over,
});
const todoRound = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  roundOf(
    todoPage(over),
    {
      type: 'form',
      fields: [{ id: 'steps', type: 'many', label: 'Chores', options: STEPS.map(s => ({ label: s.text })) }],
    },
    extra,
  );

const longRound = (over: Record<string, unknown> = {}) =>
  roundOf(
    {
      type: 'long-form',
      need: 'Answer what you like.',
      leftOut: [],
      tabs: [],
      sections: [
        { id: 'colour', title: 'The colour', body: 'Pick a colour for the gate.' },
        { id: 'note', title: 'A note', body: 'Anything to add?' },
        { id: 'plain', title: 'Just words', body: 'Nothing to answer here.' },
      ],
      ticks: { round: 1, done: {} },
      ...over,
    },
    { type: 'form', fields: FIELDS },
  );

/** Draws again inside the same shell, so the mounted parts keep their state across a new read. */
const rerender = async (element: ReactNode): Promise<void> => {
  await mounted?.render(<Shell>{element}</Shell>);
  await spin();
};

interface Spy {
  readonly ticks: Tick[];
  readonly answers: unknown[];
  fail: string | null;
  /** The machine says the step's words changed (409 stale). */
  stale: boolean;
  /** Round reads asked for (after a refusal, or a stale step). */
  stales: number;
  /** Refuse every tick request after this many have been taken (null: none). */
  refuseFrom: number | null;
  /** Holds each tick until released (null: answered at once). */
  hold: Promise<void> | null;
}
type BothProps = ItemAskProps & ItemPartsProps;
/** The two places of the page's column: what he acts in, and under it what he looks up. */
const Both = (props: BothProps) => (
  <>
    <ItemAsk {...props} />
    <ItemParts {...props} />
  </>
);
/** The round's parts to look up, as the page draws them for an item titled "The garden". */
const topOf = (round: AgendaRound) =>
  itemTop({ round, page: itemPageOf(round), title: 'The garden', notWanted: false, boxed: false });
const Rest = ({ round }: { readonly round: AgendaRound }) => (
  <>
    <ItemOverview cards={topOf(round).cards} id="A9" />
    <AgendaRoundRest
      id="A9"
      round={round}
      words={saidOnce('The garden', roundWords(round, undefined, topOf(round), false))}
    />
  </>
);
/** A shell in which the Board draws `agenda.item-work`. */
const boardShell = (panel: unknown): never =>
  ({
    runtime: {
      surfaces: [],
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({ kind: 'ready', panels: { 'item-work': panel } }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) => (slot === 'agenda.item-work' ? [{ plugin: 'board', id: 'item-work', order: 1 }] : []),
    },
  }) as never;

const draw = async (
  read: AgendaRound,
  over: Partial<BothProps> = {},
): Promise<{ root: HTMLElement; spy: Spy; reread: (next: AgendaRound) => Promise<void> }> => {
  const spy: Spy = { ticks: [], answers: [], fail: null, stale: false, stales: 0, refuseFrom: null, hold: null };
  const props: BothProps = {
    read,
    daemon: 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    owner: {},
    disabled: false,
    pressed: null,
    onAnswer: (_round, reply) => void spy.answers.push(reply),
    onTick: async tick => {
      spy.ticks.push(tick);
      if (spy.hold !== null) await spy.hold;
      if (spy.refuseFrom !== null && spy.ticks.length > spy.refuseFrom)
        throw new DaemonResponseError(0, 'The connection dropped.');
      if (spy.stale) throw new DaemonResponseError(409, 'The step was rewritten.', 'stale');
      if (spy.fail !== null) throw new DaemonResponseError(409, spy.fail);
    },
    onRefresh: () => {
      spy.stales += 1;
    },
    renderTopicTab: id => <p data-topic-tab={id}>topic page {id}</p>,
    ...over,
  };
  mounted = await mountShell(<Both {...props} />);
  /** A NEW read of the round (a new object, whatever it holds): what the machine says now. */
  const reread = async (next: AgendaRound): Promise<void> => {
    await rerender(<Both {...props} read={next} />);
  };
  return { root: mounted.container, spy, reread };
};
const box = (root: ParentNode, step: string): HTMLInputElement =>
  root.querySelector(`[data-step="${step}"] input[type="checkbox"]`) as HTMLInputElement;
const text = (root: ParentNode, selector: string): string => root.querySelector(selector)?.textContent ?? '';

describe('a to-do', () => {
  it('draws big checkboxes with their words and detail, the count and the one line', async () => {
    const { root } = await draw(todoRound());
    expect(root.querySelectorAll('[data-step]')).toHaveLength(3);
    expect(text(root, '[data-step="water"]')).toContain('Use the green can.');
    expect(text(root, '[data-item-count]')).toBe('0 of 3 done');
    expect(text(root, '[data-item-finish]')).toBe('Mark all as done');
  });

  it('draws by the page type: a one-step to-do whose action is got-it is still a to-do', async () => {
    const read = roundOf(todoPage({ steps: [STEPS[0]] }), { type: 'got-it' });
    const { root } = await draw(read);
    expect(root.querySelectorAll('[data-step]')).toHaveLength(1);
  });

  it('shows a tick at once, sends it with the round, and counts it', async () => {
    const { root, spy } = await draw(todoRound());
    await click(root, '[data-step="water"] input');
    expect(box(root, 'water').checked).toBe(true);
    expect(spy.ticks).toEqual([{ round: 1, step: 'water', text: 'Water the ferns', done: true }]);
    expect(text(root, '[data-item-count]')).toBe('1 of 3 done');
    await click(root, '[data-step="water"] input');
    expect(spy.ticks.at(-1)).toEqual({ round: 1, step: 'water', text: 'Water the ferns', done: false });
  });

  it('puts a refused tick back and says why in the machine’s words', async () => {
    const { root, spy } = await draw(todoRound());
    spy.fail = 'The list was rewritten.';
    await click(root, '[data-step="prune"] input');
    expect(box(root, 'prune').checked).toBe(false);
    expect(text(root, '[data-item-refused]')).toContain('The list was rewritten.');
    expect(text(root, '[data-item-count]')).toBe('0 of 3 done');
  });

  it('puts the box back and says "This step has changed" when the words under it changed, and reads the round again', async () => {
    const { root, spy } = await draw(todoRound());
    spy.stale = true;
    await click(root, '[data-step="rest"] input');
    expect(box(root, 'rest').checked).toBe(false);
    expect(text(root, '[data-item-refused]')).toContain('This step has changed');
    expect(spy.stales).toBe(1);
  });

  it('shows the ticks the machine holds, and a read that changed (another device) wins', async () => {
    const { root } = await draw(todoRound({ ticks: { round: 1, done: { rest: '2026-01-01T00:00:00Z' } } }));
    expect(box(root, 'rest').checked).toBe(true);
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={() => {}}
        onTick={async () => {}}
        owner={{}}
        pressed={null}
        read={todoRound({ ticks: { round: 1, done: { prune: '2026-01-01T00:00:00Z' } } })}
        renderTopicTab={() => null}
      />,
    );
    await spin();
    expect(box(root, 'rest').checked).toBe(false);
    expect(box(root, 'prune').checked).toBe(true);
  });

  it('Mark all as done ticks what is left, then answers with every step by its words', async () => {
    const { root, spy } = await draw(todoRound({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } } }));
    await click(root, '[data-item-finish]');
    expect(spy.ticks.map(t => t.step).sort()).toEqual(['prune', 'rest']);
    expect(spy.answers).toEqual([
      { type: 'form', values: { steps: ['Water the ferns', 'Prune the vine', 'Rest a while'] } },
    ]);
  });

  it('answers nothing when the machine refused a tick', async () => {
    const { root, spy } = await draw(todoRound());
    spy.fail = 'Not now.';
    await click(root, '[data-item-finish]');
    expect(spy.answers).toEqual([]);
    expect(text(root, '[data-item-refused]')).toContain('Not now.');
  });

  it('with every step done the button says Finish the list, and a got-it round answers got-it', async () => {
    const done = { water: 'x', rest: 'x' };
    const read = roundOf(todoPage({ steps: [STEPS[0], STEPS[2]], ticks: { round: 1, done } }), { type: 'got-it' });
    const { root, spy } = await draw(read);
    expect(text(root, '[data-item-finish]')).toBe('Finish the list');
    await click(root, '[data-item-finish]');
    expect(spy.ticks).toEqual([]);
    expect(spy.answers).toEqual([{ type: 'got-it' }]);
  });

  it('stops ticks when the round cannot be acted on (disabled, answered, or answering)', async () => {
    for (const [over, extra] of [
      [{}, {}],
      [{}, { state: 'answered' }],
      [{}, { answering: true }],
    ] as const) {
      const { root, spy } = await draw(todoRound(over, extra), {
        disabled: extra === undefined || Object.keys(extra).length === 0,
      });
      expect(box(root, 'water').disabled).toBe(true);
      expect(spy.ticks).toEqual([]);
      await mounted?.unmount();
    }
  });
});

describe('parts left out', () => {
  it('draws no need part, and no heading, when need is left out', async () => {
    const { root } = await draw(todoRound({ leftOut: ['need'], need: undefined }));
    expect(root.querySelector('[data-ask-part="need"]')).toBeNull();
    expect(root.textContent).not.toContain('What I need from you');
    expect(root.querySelector('[data-step]')).not.toBeNull();
  });

  it('draws the need as the page’s own section when it is there', async () => {
    const { root } = await draw(todoRound());
    expect(text(root, '[data-ask-part="need"]')).toContain('Do the three chores.');
  });

  it('draws no tab strip when tabs are left out, whatever tabs the page holds', async () => {
    const { root } = await draw(todoRound({ leftOut: ['tabs'], tabs: [{ id: 'n', title: 'N', body: 'b' }] }));
    expect(root.querySelector('[role="tablist"]')).toBeNull();
  });

  it('has no "Now" tab: the first of its own tabs is open, one alone is named by a heading, none means no row at all', async () => {
    const own = [
      { id: 'notes', title: 'Notes', body: 'Fern notes.' },
      { id: 'more', title: 'Costs', body: 'Ten a week.' },
    ];
    const { root } = await draw(todoRound({ tabs: own }));
    expect([...root.querySelectorAll('[role="tab"]')].map(each => each.textContent)).toEqual(['Notes', 'Costs']);
    expect(root.textContent).toContain('Fern notes.');
    await mounted?.unmount();
    const one = await draw(todoRound({ tabs: own.slice(0, 1) }));
    expect(one.root.querySelector('[role="tab"]')).toBeNull();
    expect(text(one.root, '[data-item-looked-up] h2')).toBe('Notes');
    await mounted?.unmount();
    const none = await draw(todoRound());
    expect(none.root.querySelector('[data-item-looked-up]')).toBeNull();
  });

  it('the round words draw no about and no where for an item that leaves them out, and no background (the plain copy of need and tabs)', async () => {
    const read = roundOf(todoPage({ leftOut: ['about', 'where'] }), { type: 'got-it' });
    (read.agenda as { context: string }).context = '## Notes\n\nA copy of the tabs.';
    mounted = await mountShell(<Rest round={read} />);
    const root = mounted.container;
    expect(root.querySelector('[data-item-card], [data-now-part], [data-ask-part]')).toBeNull();
    expect(root.textContent).not.toContain('The garden needs a few chores.');
    expect(root.textContent).not.toContain('Two chores are left.');
  });

  it('an agenda with NO page has its cards too, and its background in "Now"; in the box of a yes what it is about is no card', async () => {
    const read = roundOf({}, { type: 'got-it' });
    (read as { page?: unknown }).page = undefined;
    (read.agenda as { context: string }).context = 'Some background.';
    mounted = await mountShell(<Rest round={read} />);
    const root = mounted.container;
    expect([...root.querySelectorAll('[data-item-card]')].map(each => each.textContent)).toEqual([
      'ContextThe garden needs a few chores.',
      `Where we are${read.agenda.whereWeAre}`,
    ]);
    expect(text(root, '[data-now-part="update"]')).toBe('BackgroundSome background.');
    const boxed = itemTop({ round: read, page: undefined, title: 'The garden', notWanted: false, boxed: true });
    expect(boxed.cards.map(card => card.label)).toEqual(['Where we are']);
    expect(roundWords(read, undefined, boxed, true).about).toBe('The garden needs a few chores.');
  });
});

describe('"Now" of an item from before', () => {
  const withPage = (page: Record<string, unknown>) => {
    const read = roundOf(page, { type: 'got-it' });
    (read.agenda as { whereWeAre: string }).whereWeAre = 'Two chores are left.';
    (read.agenda as { context: string }).context = 'The plain copy of the whole page.';
    return read;
  };

  it('is one text with every word that stands on no card, in one order; the plain copy is not among them', async () => {
    const old = { type: 'got-it', leftOut: [], tabs: [], around: 'The shed is next door.', basis: 'A note.' };
    mounted = await mountShell(<Rest round={withPage(old)} />);
    expect(text(mounted.container, '.fy-now-text')).toMatch(/^The shed is next door\.\s*Based on: A note\.$/u);
    expect(text(mounted.container, '[data-item-card="Where we are"]')).toBe('Where we areTwo chores are left.');
    expect(mounted.container.textContent).not.toContain('The plain copy');
  });

  it('stands whole in a Request as well', async () => {
    const asked = withPage({ type: 'got-it', leftOut: [], tabs: [], around: 'Beside the shed.' });
    (asked as { request?: unknown }).request = { yes: ['go'] };
    mounted = await mountShell(<Rest round={asked} />);
    expect(mounted.container.querySelector('.fy-now-text')?.textContent).toContain('Beside the shed.');
  });

  it('keeps what is needed apart from what is told, so it stands once, over the answers', () => {
    const read = withPage({ type: 'got-it', leftOut: [], tabs: [], around: 'Beside it.', need: 'Look at the shed.' });
    const words = roundWords(read, undefined, topOf(read), false);
    expect([words.where, words.need]).toEqual(['Beside it.', 'Look at the shed.']);
  });
});

describe('the card of a task\u2019s result', () => {
  const long = `nova says: ${'A long report of the work. '.repeat(30)}The old rows are deleted and cannot come back.`;
  const resultRound = (tasks: string[]) => {
    const read = roundOf({}, { type: 'got-it' });
    (read as { page?: unknown }).page = undefined;
    (read.agenda as { context: string }).context = long;
    (read.agenda.links as { tasks: string[] }).tasks = tasks;
    return read;
  };

  it('puts what the ferret said OPEN under its name, so a warning is read before the press', async () => {
    mounted = await mountShell(<Rest round={resultRound(['F1'])} />);
    const part = mounted.container.querySelector('[data-ask-part="background"]');
    expect(part?.getAttribute('aria-label')).toBe('What Nova says');
    expect(part?.textContent).toContain('cannot come back');
    expect(part?.querySelector('[aria-expanded]')).toBeNull();
    expect(part?.textContent).not.toContain('nova says:');
  });

  it('says of any other item without a page that it is its background, whole', async () => {
    mounted = await mountShell(<Rest round={resultRound([])} />);
    expect(mounted.container.querySelector('[data-ask-part="background"]')).toBeNull();
    expect(text(mounted.container, '[data-now-part="update"]')).toContain('Background');
    expect(text(mounted.container, '[data-now-part="update"]')).toContain('cannot come back');
  });
});

describe('a long form', () => {
  it('puts each answer right under its question, and nothing under a section with no field', async () => {
    const { root } = await draw(longRound());
    expect(
      root.querySelector('[data-section="colour"] [data-form-field], [data-section="colour"] input[type="radio"]'),
    ).not.toBeNull();
    expect(root.querySelector('[data-section="plain"] input, [data-section="plain"] textarea')).toBeNull();
    expect(text(root, '[data-item-count]')).toBe('0 of 2 answered');
    expect((root.querySelector('[data-item-send]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('marks the recommended pick with a small badge and picks nothing for him', async () => {
    const { root } = await draw(longRound());
    expect(text(root, '[data-section="colour"]')).toContain('My pick');
    expect(root.querySelectorAll('input:checked')).toHaveLength(0);
  });

  it('counts answers, requires none, and sends what is answered', async () => {
    const { root, spy } = await draw(longRound());
    const row = [...root.querySelectorAll<HTMLElement>('[data-section="colour"] label')].find(l =>
      l.textContent?.includes('Plum'),
    );
    await interact(() => (row?.querySelector('input') ?? row)?.click());
    await spin();
    expect(text(root, '[data-item-count]')).toBe('1 of 2 answered');
    await click(root, '[data-item-send]');
    expect(spy.answers).toEqual([{ type: 'form', values: { colour: 'Plum' } }]);
  });
});

describe('tabs', () => {
  const withTabs = (tabs: unknown[]) => todoRound({ tabs });
  const TABS = [
    { id: 'notes', title: 'Notes', body: 'Fern notes live here.' },
    { id: 'plants', fromTopic: 'garden' },
    { id: 'spec', fromWork: 'spec', task: 'F12' },
  ];

  it('draws no tab strip for an item with no tabs', async () => {
    const { root } = await draw(todoRound());
    expect(root.querySelector('[role="tablist"]')).toBeNull();
  });

  it('starts on the first tab, with the item’s own page over the row, and switches to another tab’s text', async () => {
    const { root } = await draw(withTabs(TABS));
    expect([...root.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual([
      'Notes',
      'garden',
      'Spec of F12',
    ]);
    expect(root.querySelector('[data-step]')).not.toBeNull();
    expect(root.textContent).toContain('Fern notes live here.');
    await click(root, '[data-item-tab="plants"]');
    expect(root.textContent).not.toContain('Fern notes live here.');
    await click(root, '[data-item-tab="notes"]');
    expect(root.textContent).toContain('Fern notes live here.');
    // The tabs are what he looks up: what he acts in stays over them, whichever is open.
    expect(root.querySelector('[data-step]')).not.toBeNull();
  });

  describe('the pages of the topic that lie under a group ("Plan / Costs")', () => {
    const TITLES: Record<string, string> = {
      plan: 'Plan',
      costs: 'Plan / Costs',
      dates: 'Plan / Dates',
      other: 'Other',
    };
    const drawGroup = () =>
      draw(withTabs([{ id: 'notes', title: 'Notes', body: 'Fern notes.' }]), {
        topicPages: ['plan', 'costs', 'dates', 'other'],
        topicTabTitle: id => TITLES[id],
      });
    const names = (root: ParentNode): (string | null)[] =>
      [...root.querySelectorAll('[role="tab"]')].map(each => each.textContent);

    it('stand as ONE tab for the group, said as "Plan, 3 pages" to a screen reader; a page with no group stays its own tab', async () => {
      const { root } = await drawGroup();
      expect(names(root)).toEqual(['Notes', 'Plan', 'Other']);
      expect(root.querySelector('[data-item-tab="topic:plan"]')?.getAttribute('aria-label')).toBe('Plan, 3 pages');
      expect(root.querySelector('[data-item-tab="topic:other"]')?.getAttribute('aria-label')).toBeNull();
    });

    it('open the page last read and a small list on a press; a choice opens that page and the tab says "Plan: Costs"', async () => {
      const { root } = await drawGroup();
      await click(root, '[data-item-tab="topic:plan"]');
      await spin();
      expect(root.querySelector('[data-topic-tab="plan"]')).not.toBeNull();
      expect([...root.querySelectorAll('[data-pagelist-page]')].map(each => each.textContent)).toEqual([
        '✓Plan',
        'Costs',
        'Dates',
      ]);
      await click(root, '[data-pagelist-page="topic:costs"]');
      await spin();
      expect(root.querySelector('[data-pagelist]')).toBeNull();
      expect(root.querySelector('[data-topic-tab="costs"]')).not.toBeNull();
      expect(names(root)).toEqual(['Notes', 'Plan: Costs', 'Other']);
      // Away and back: the group opens on the page last read in it.
      await click(root, '[data-item-tab="notes"]');
      await click(root, '[data-item-tab="topic:costs"]');
      await spin();
      expect(root.querySelector('[data-topic-tab="costs"]')).not.toBeNull();
    });

    it('with every page in ONE group and no tab of its own, the pages stay flat: a row to press, no list', async () => {
      const { root } = await draw(todoRound(), {
        topicPages: ['plan', 'costs', 'dates'],
        topicTabTitle: id => TITLES[id],
      });
      expect(names(root)).toEqual(['Plan', 'Plan / Costs', 'Plan / Dates']);
      await click(root, '[data-item-tab="topic:costs"]');
      await spin();
      expect(root.querySelector('[data-topic-tab="costs"]')).not.toBeNull();
      expect(root.querySelector('[data-pagelist]')).toBeNull();
    });

    it('an arrow key along the tabs opens the page and not the list', async () => {
      const { root } = await drawGroup();
      const notes = root.querySelector('[data-item-tab="notes"]') as HTMLElement;
      await interact(() => {
        notes.focus();
        notes.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      await spin();
      expect(root.querySelector('[data-item-tab="topic:plan"]')?.getAttribute('aria-selected')).toBe('true');
      expect(root.querySelector('[data-pagelist]')).toBeNull();
    });
  });

  it('draws a from-topic tab through the topic page body it is handed, titled by the topic', async () => {
    const { root } = await draw(withTabs(TABS), { topicTabTitle: id => (id === 'garden' ? 'The garden' : undefined) });
    expect(root.querySelector('[data-item-tab="plants"]')?.textContent).toBe('The garden');
    await click(root, '[data-item-tab="plants"]');
    expect(root.querySelector('[data-topic-tab="garden"]')).not.toBeNull();
  });

  it('marks the tab of a topic’s page with the topic’s mark, and no other tab', async () => {
    const { root } = await draw(withTabs(TABS));
    const marked = [...root.querySelectorAll('[role="tab"]')].filter(tab => tab.querySelector('[data-topic-mark]'));
    expect(marked.map(tab => tab.getAttribute('data-item-tab'))).toEqual(['plants']);
  });

  it('gives each topic tab its own key: a pick made inside one page is not carried to the next', async () => {
    const Counter = ({ id }: { readonly id: string }) => {
      const [picked, setPicked] = useState(false);
      return (
        <button data-probe={id} onClick={() => setPicked(true)} type="button">
          {picked ? 'Table' : 'Chart'}
        </button>
      );
    };
    const two = [
      { id: 'a', fromTopic: 'garden' },
      { id: 'b', fromTopic: 'shed' },
    ];
    const { root } = await draw(withTabs(two), { renderTopicTab: id => <Counter id={id} /> });
    await click(root, '[data-item-tab="a"]');
    await click(root, '[data-probe="garden"]');
    expect(text(root, '[data-probe="garden"]')).toBe('Table');
    await click(root, '[data-item-tab="b"]');
    expect(text(root, '[data-probe="shed"]')).toBe('Chart');
    // The same page body under both: a second one with the SAME component type must start fresh, not carry the pick.
    await click(root, '[data-item-tab="a"]');
    expect(text(root, '[data-probe="garden"]')).toBe('Chart');
  });

  it('a from-work panel is a new panel on the next tab: nothing of Spec of F12 stays under Spec of F13', async () => {
    const panel = (props: Record<string, unknown>): ReactNode => {
      if (!isAgendaItemWorkSlotProps(props)) return null;
      return <Approvable task={props.task} />;
    };
    const Approvable = ({ task }: { readonly task: string }) => {
      const [approved, setApproved] = useState(false);
      return (
        <div data-work-panel={task}>
          <p>Spec of {task}</p>
          <button data-approve="" onClick={() => setApproved(true)} type="button">
            {approved ? 'Approved' : 'Approve'}
          </button>
        </div>
      );
    };
    const shell = boardShell(panel);
    const read = withTabs([
      { id: 'one', fromWork: 'spec', task: 'F12' },
      { id: 'two', fromWork: 'spec', task: 'F13' },
    ]);
    mounted = await mount(
      <ShellContext.Provider value={shell}>
        <RouterProvider>
          <Both
            daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            disabled={false}
            onAnswer={() => {}}
            onTick={async () => {}}
            owner={{}}
            pressed={null}
            read={read}
            renderTopicTab={() => null}
          />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    const root = mounted.container;
    await click(root, '[data-item-tab="one"]');
    await click(root, '[data-approve]');
    expect(root.textContent).toContain('Approved');
    await click(root, '[data-item-tab="two"]');
    expect(root.querySelector('[data-work-panel="F13"]')).not.toBeNull();
    expect(root.querySelector('[data-work-panel="F12"]')).toBeNull();
    expect(root.textContent).not.toContain('Approved');
  });

  it('a from-work tab says its one line where no plugin fills the slot', async () => {
    const { root } = await draw(withTabs(TABS));
    await click(root, '[data-item-tab="spec"]');
    expect(root.textContent).toContain('See the spec of');
    expect(root.textContent).toContain('F12');
  });

  it('the documents of its task never come before a page of its topic that is still on its way: no tab that stands is moved', async () => {
    // The Board answers at once, the topic later.
    const panel = ({ onDocuments }: AgendaItemWorkSlotProps): null => {
      useEffect(() => onDocuments?.([{ kind: 'discovery', name: 'Discovery' }]), [onDocuments]);
      return null;
    };
    const item = (over: Partial<ItemPartsProps>) => (
      <ShellContext.Provider value={boardShell(panel)}>
        <RouterProvider>
          <ItemParts
            daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            read={withTabs([{ id: 'own', title: 'Own notes', body: 'Fern notes.' }])}
            renderTopicTab={() => null}
            task="F12"
            topicTabTitle={() => 'Costs'}
            {...over}
          >
            <p>What is asked</p>
          </ItemParts>
        </RouterProvider>
      </ShellContext.Provider>
    );
    mounted = await mount(item({ topicComing: true }));
    await spin();
    const root = mounted.container;
    const names = () => [...root.querySelectorAll('[role="tab"]')].map(each => each.textContent);
    expect(names()).toEqual(['Now', 'Own notes']);
    await mounted.render(item({ topicComing: false, topicPages: ['costs'] }));
    await spin();
    expect(names()).toEqual(['Now', 'Own notes', 'Costs', 'Discovery']);
  });

  it('over a document of a task ONE bar holds "Open task" and "Full screen" as icons, right before the document; full screen says Back in words', async () => {
    const { root } = await draw(withTabs([...TABS, { id: 'own', title: 'Own notes', body: 'Fern notes.' }]));
    await click(root, '[data-item-tab="spec"]');
    const bar = () => root.querySelector('[data-item-full-bar]');
    const names = () => [...(bar()?.querySelectorAll('button') ?? [])].map(each => each.getAttribute('aria-label'));
    expect(root.querySelectorAll('[data-item-full-bar]')).toHaveLength(1);
    expect(root.querySelectorAll('[data-open-task]')).toHaveLength(1);
    expect(names()).toEqual(['Open task', 'Full screen']);
    expect(bar()?.textContent).toBe('');
    expect(bar()?.hasAttribute('data-over-doc')).toBe(true);
    expect(bar()?.nextElementSibling?.textContent).toContain('See the spec of');
    await click(root, '[data-item-full]');
    expect(names()).toEqual(['Open task', 'Back to the item']);
    expect(text(root, '[data-item-full]')).toBe('Back');
    await click(root, '[data-item-full]');
    // A page the ferret wrote itself has no task and no version: its one button stands at the end of the row of tabs, and nothing stands over the text.
    await click(root, '[data-item-tab="own"]');
    expect(names()).toEqual(['Full screen']);
    expect(bar()?.textContent).toBe('');
    expect(bar()?.hasAttribute('data-over-doc')).toBe(false);
    expect(bar()?.previousElementSibling?.querySelector('[role="tablist"]')).not.toBeNull();
    const drawn = () =>
      [...(root.querySelector('.fy-item__panel')?.children ?? [])].filter(each => !each.hasAttribute('hidden'));
    expect(drawn()[0]?.textContent).toContain('Fern notes.');
    // The same button going in and out, so the focus stays on it.
    const button = root.querySelector('[data-item-full]');
    await click(root, '[data-item-full]');
    expect(text(root, '[data-item-full]')).toBe('Back');
    expect(root.querySelector('[data-item-full]')).toBe(button);
    await click(root, '[data-item-full]');
    expect(root.querySelector('[data-item-full]')).toBe(button);
  });

  it('the room of "Full screen" stays free beside the tabs on every page, but only where a page of the item brings that button there', async () => {
    const room = (root: Element) => root.querySelectorAll('.fy-item__top > [data-item-full-room]').length;
    const { root } = await draw(withTabs(TABS));
    expect(room(root), 'a page of its own: the button itself stands there').toBe(0);
    await click(root, '[data-item-tab="plants"]');
    expect(room(root), 'a page of a topic, which has no such button').toBe(1);
    await click(root, '[data-item-tab="spec"]');
    expect(room(root), 'a document of a task, whose button stands over the text').toBe(1);
    await mounted?.unmount();
    // No page of its own: the button never comes into this row, and the tabs have it whole.
    const { root: other } = await draw(withTabs(TABS.slice(1)));
    expect(room(other), 'a page of a topic').toBe(0);
    await click(other, '[data-item-tab="spec"]');
    expect(room(other), 'a document').toBe(0);
  });

  it('one page alone has its name and "Full screen" in one row', async () => {
    const { root } = await draw(withTabs([{ id: 'own', title: 'Own notes', body: 'Fern notes.' }]), { children: null });
    expect(root.querySelector('[role="tablist"]')).toBeNull();
    const bar = root.querySelector('[data-item-full-bar]');
    expect(bar?.previousElementSibling?.textContent).toBe('Own notes');
    expect(bar?.parentElement?.children).toHaveLength(2);
  });
});

describe('a tick that is refused goes back to what the machine last confirmed', () => {
  it('case a: ticked (kept), then unticked and refused: the box stays ticked', async () => {
    const { root, spy } = await draw(todoRound());
    await click(root, '[data-step="water"] input');
    spy.refuseFrom = 1;
    await click(root, '[data-step="water"] input');
    expect(box(root, 'water').checked).toBe(true);
    expect(text(root, '[data-item-count]')).toBe('1 of 3 done');
    expect(spy.stales).toBe(1);
  });

  it('case b: done on the machine, unticked (kept), ticked again and refused: the box stays unticked', async () => {
    const { root, spy } = await draw(todoRound({ ticks: { round: 1, done: { rest: '2026-01-01T00:00:00Z' } } }));
    await click(root, '[data-step="rest"] input');
    expect(box(root, 'rest').checked).toBe(false);
    spy.refuseFrom = 1;
    await click(root, '[data-step="rest"] input');
    expect(box(root, 'rest').checked).toBe(false);
  });

  it('reads the round again after any refusal, not only when the words changed', async () => {
    const { root, spy } = await draw(todoRound());
    spy.fail = 'No.';
    await click(root, '[data-step="water"] input');
    expect(spy.stales).toBe(1);
  });

  it('a new read of the same ticks drops what only this device believed (a second device unticked it)', async () => {
    const { root, spy, reread } = await draw(todoRound());
    await click(root, '[data-step="water"] input');
    expect(box(root, 'water').checked).toBe(true);
    expect(spy.ticks).toHaveLength(1);
    await reread(todoRound());
    expect(box(root, 'water').checked).toBe(false);
  });

  it('two quick taps are never two requests at once: the last value wins, one after the other', async () => {
    const { root, spy } = await draw(todoRound());
    const input = box(root, 'water');
    await interact(() => {
      input.click();
      input.click();
    });
    await spin();
    // Ticked, then unticked before the first went out: the machine already holds "open", so nothing is sent.
    expect(spy.ticks).toEqual([]);
    expect(box(root, 'water').checked).toBe(false);
  });

  it('keeps a step called constructor out of the ticked ones', async () => {
    const odd = roundOf(
      todoPage({ steps: [{ id: 'constructor', text: 'Odd one' }, STEPS[1]], ticks: { round: 1, done: {} } }),
      { type: 'form', fields: [] },
    );
    const { root } = await draw(odd);
    expect(box(root, 'constructor').checked).toBe(false);
  });
});

describe('tabs, more', () => {
  it('a tab called now is an ordinary tab: it is open first and the item’s own page stands over it', async () => {
    const { root } = await draw(
      todoRound({
        tabs: [
          { id: 'now', title: 'Mine', body: 'Words of the ferret tab.' },
          { id: 'other', title: 'Other', body: 'Other words.' },
        ],
      }),
    );
    expect(root.querySelector('[data-step]')).not.toBeNull();
    expect([...root.querySelectorAll('[aria-selected="true"]')]).toHaveLength(1);
    expect(root.textContent).toContain('Words of the ferret tab.');
    await click(root, '[data-item-tab="other"]');
    expect(root.textContent).not.toContain('Words of the ferret tab.');
    expect(root.querySelector('[data-step]')).not.toBeNull();
  });

  it('draws every tab in a row that scrolls sideways, with no "More" behind a press', async () => {
    const tabs = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({
      id,
      title: `Page ${id} of the long garden notes`,
      body: id,
    }));
    const { root } = await draw(todoRound({ tabs }));
    expect(root.querySelectorAll('[role="tab"]')).toHaveLength(6);
    expect(root.querySelector('[data-page-tabs-more]')).toBeNull();
    expect(root.querySelector('[data-sideways]')).not.toBeNull();
  });

  it('names a tab of a kind it does not know, keeps the rest of the page, and keeps the ticks', async () => {
    const { root } = await draw(
      todoRound({
        tabs: [
          { id: 'maps', fromWork: 'maps', task: 'F1' },
          { id: 'odd', weird: true },
          { id: 'notes', title: 'Notes', body: 'Fern notes.' },
        ],
        ticks: { round: 1, done: { rest: '2026-01-01T00:00:00Z' } },
      }),
    );
    expect(box(root, 'rest').checked).toBe(true);
    expect([...root.querySelectorAll('[role="tab"]')].map(each => each.textContent)).toEqual(['More', 'More', 'Notes']);
    await click(root, '[data-item-tab="maps"]');
    expect(root.querySelector('[data-item-unknown]')?.textContent).toContain('Update the app to see this page.');
  });

  it('moves along the tabs with the arrow keys', async () => {
    const { root } = await draw(
      todoRound({
        tabs: [
          { id: 'first', title: 'First', body: 'First words.' },
          { id: 'notes', title: 'Notes', body: 'Fern notes.' },
        ],
      }),
    );
    const first = root.querySelector('[data-item-tab="first"]') as HTMLElement;
    await interact(() =>
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })),
    );
    await spin();
    expect(root.querySelector('[data-item-tab="notes"]')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe('a long form, more', () => {
  const yesno = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    roundOf(
      {
        type: 'long-form',
        need: 'Answer if you wish.',
        leftOut: [],
        tabs: [],
        sections: [{ id: 'photos', title: 'Old photos', body: '', ...over }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] },
      extra,
    );

  it('prints the question of a field when it is not the section’s title', async () => {
    const { root } = await draw(yesno());
    expect(text(root, '[data-item-field-label]')).toBe('Delete them all?');
  });

  it('prints no second question when the field says what the title says', async () => {
    const same = roundOf(
      {
        type: 'long-form',
        leftOut: [],
        tabs: [],
        need: 'Answer if you wish.',
        sections: [{ id: 'photos', title: 'Delete them all?', body: '' }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] },
    );
    const { root } = await draw(same);
    expect(root.querySelector('[data-item-field-label]')).toBeNull();
  });

  const pickYes = async (root: HTMLElement): Promise<void> => {
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
  };

  it('opens a new round blank: round 1’s answers are not round 2’s', async () => {
    const first = yesno();
    const owner = {};
    const { root } = await draw(first, { owner });
    await pickYes(root);
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
    const second = yesno();
    (second.agenda as unknown as { rounds: unknown[] }).rounds = [{}, {}];
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={() => {}}
        onTick={async () => {}}
        owner={owner}
        pressed={null}
        read={second}
        renderTopicTab={() => null}
      />,
    );
    await spin();
    expect(text(root, '[data-item-count]')).toBe('0 of 1 answered');
  });

  it('two machines never share a draft for the same ask', async () => {
    const owner = {};
    const { root } = await draw(yesno(), { owner, daemon: 'fy_daemon_one' });
    await pickYes(root);
    await mounted?.unmount();
    const other = await draw(yesno(), { owner, daemon: 'fy_daemon_two' });
    expect(text(other.root, '[data-item-count]')).toBe('0 of 1 answered');
  });

  it('a changed question loses its answer and says so', async () => {
    const owner = {};
    const { root } = await draw(yesno({ body: 'Delete them?' }), { owner });
    await pickYes(root);
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={() => {}}
        onTick={async () => {}}
        owner={owner}
        pressed={null}
        read={yesno({ body: 'Keep them?' })}
        renderTopicTab={() => null}
      />,
    );
    await spin();
    expect(text(root, '[data-item-count]')).toBe('0 of 1 answered');
    expect(root.querySelector('[data-item-questions-changed]')).not.toBeNull();
  });

  it('an answered round shows what was answered, with no count and no Send', async () => {
    const read = yesno({}, { state: 'answered' });
    (read.agenda as unknown as { rounds: unknown[] }).rounds = [
      { reply: { answer: { type: 'form', values: { photos: 'No' } } } },
    ];
    const { root } = await draw(read);
    expect(root.querySelector('[data-item-count]')).toBeNull();
    expect(root.querySelector('[data-item-send]')).toBeNull();
    expect(text(root, '[data-item-given]')).toContain('No');
  });
});

describe('Finish waits for every tick (read 2, block 3)', () => {
  it('a tick still on its way is waited for: nothing is answered until it is released', async () => {
    const { root, spy } = await draw(
      todoRound({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z', rest: '2026-01-01T00:00:00Z' } } }),
    );
    let release: () => void = () => {};
    spy.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    await click(root, '[data-step="prune"] input');
    expect(spy.ticks).toHaveLength(1);
    await click(root, '[data-item-finish]');
    expect(spy.answers).toEqual([]);
    release();
    await spin();
    await spin();
    expect(spy.answers).toHaveLength(1);
  });

  it('a tick that is refused while Finish waits: no answer at all', async () => {
    const { root, spy } = await draw(
      todoRound({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z', rest: '2026-01-01T00:00:00Z' } } }),
    );
    let release: () => void = () => {};
    spy.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    spy.fail = 'Closed.';
    await click(root, '[data-step="prune"] input');
    await click(root, '[data-item-finish]');
    release();
    await spin();
    await spin();
    expect(spy.answers).toEqual([]);
    expect(root.querySelector('[data-item-refused]')).not.toBeNull();
  });
});

describe('a second tap carries what he saw (read 2, point 7)', () => {
  it('sends the words and the round of the moment he tapped, not of the moment it goes out', async () => {
    const { root, spy, reread } = await draw(todoRound());
    let release: () => void = () => {};
    spy.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    await click(root, '[data-step="water"] input');
    // A rewrite lands while the first is on its way, then he taps the same box again.
    await reread(todoRound({ steps: [{ id: 'water', text: 'Water the ferns, gently' }, ...STEPS.slice(1)] }));
    await click(root, '[data-step="water"] input');
    release();
    await spin();
    await spin();
    expect(spy.ticks[0]?.text).toBe('Water the ferns');
  });
});

describe('a lost answer is not called a refusal (read 2, point 6)', () => {
  it('says there was no answer from the machine, and reads again', async () => {
    const { root, spy } = await draw(todoRound());
    spy.refuseFrom = 0;
    await click(root, '[data-step="water"] input');
    expect(text(root, '[data-item-refused]')).toContain('No answer from the machine');
    expect(spy.stales).toBe(1);
  });
});

describe('a closed to-do (read 2, point 10)', () => {
  it('keeps its ticks and its count and has no button', async () => {
    const { root } = await draw(
      todoRound({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } } }, { state: 'answered' }),
    );
    expect(box(root, 'water').checked).toBe(true);
    expect(root.querySelector('[data-item-count]')).not.toBeNull();
    expect(root.querySelector('[data-item-finish]')).toBeNull();
  });
});

describe('a rewrite that changes words and adds a question (read 2, block 2)', () => {
  it('the old pick is not counted, not shown, not sent, and a text answer is shown once under its question', async () => {
    const owner = {};
    const two = (body: string, more: boolean) =>
      roundOf(
        {
          type: 'long-form',
          need: 'Answer if you wish.',
          leftOut: [],
          tabs: [],
          sections: [
            { id: 'photos', title: 'Old photos', body },
            { id: 'story', title: 'Your story', body: 'Tell it.' },
            ...(more ? [{ id: 'extra', title: 'One more', body: '' }] : []),
          ],
          ticks: { round: 1, done: {} },
        },
        {
          type: 'form',
          fields: [
            { id: 'photos', type: 'yesno', label: 'Delete them all?' },
            { id: 'story', type: 'text', label: 'Your story' },
            ...(more ? [{ id: 'extra', type: 'yesno', label: 'One more?' }] : []),
          ],
        },
      );
    const { root, spy } = await draw(two('Delete them?', false), { owner });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    expect(text(root, '[data-item-count]')).toBe('1 of 2 answered');
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={(_round, reply) => void spy.answers.push(reply)}
        onTick={async () => {}}
        owner={owner}
        pressed={null}
        read={two('Keep them?', true)}
        renderTopicTab={() => null}
      />,
    );
    expect(text(root, '[data-item-count]')).toBe('0 of 3 answered');
    expect(root.querySelector('[data-item-send]')?.hasAttribute('disabled')).toBe(true);
    expect(text(root, '[data-item-questions-changed]')).toContain('Old photos');
    // A pick that cannot be kept says so and asks again; it never claims his words are gone while they stand below.
    expect(text(root, '[data-item-questions-changed]')).toContain('Please answer it again.');
    expect(text(root, '[data-item-questions-changed]')).not.toContain('is gone');
    // He answers it again: the request goes, and no empty line is left behind.
    const again = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('No'),
    );
    await interact(() => again?.click());
    await spin();
    expect(text(root, '[data-item-count]')).toBe('1 of 3 answered');
    expect(root.querySelector('[data-item-questions-changed]')).toBeNull();
  });

  it('a pick whose question was taken out is not asked for again: it says it is not asked any more', async () => {
    const owner = {};
    const three = (withPhotos: boolean) =>
      roundOf(
        {
          type: 'long-form',
          need: 'Answer if you wish.',
          leftOut: [],
          tabs: [],
          sections: [
            ...(withPhotos ? [{ id: 'photos', title: 'Old photos', body: '' }] : []),
            { id: 'story', title: 'Your story', body: 'Tell it.' },
          ],
          ticks: { round: 1, done: {} },
        },
        {
          type: 'form',
          fields: [
            ...(withPhotos ? [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] : []),
            { id: 'story', type: 'text', label: 'Your story' },
          ],
        },
      );
    const { root } = await draw(three(true), { owner });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={() => {}}
        onTick={async () => {}}
        owner={owner}
        pressed={null}
        read={three(false)}
        renderTopicTab={() => null}
      />,
    );
    const said = text(root, '[data-item-questions-changed]');
    expect(said).toContain('Old photos');
    expect(said).toContain('not asked any more');
    expect(said).not.toContain('answer it again');
  });
});

describe('a reload keeps a half-filled long form (read 2, block 5)', () => {
  const yesno = () =>
    roundOf(
      {
        type: 'long-form',
        need: 'Answer if you wish.',
        leftOut: [],
        tabs: [],
        sections: [{ id: 'photos', title: 'Old photos', body: '' }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] },
    );

  it('a page drawn again with a NEW memory (a reload) finds the pick on the device', async () => {
    const { root } = await draw(yesno(), { owner: {} });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
    flushKept();
    await mounted?.unmount();
    const again = await draw(yesno(), { owner: {} });
    expect(text(again.root, '[data-item-count]')).toBe('1 of 1 answered');
  });

  it('stays on the device when the round turns answered elsewhere: it is what the page shows as "not sent"', async () => {
    const { root } = await draw(yesno(), { owner: {} });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    await mounted?.unmount();
    const closed = yesno();
    (closed as { state: string }).state = 'answered';
    await draw(closed, { owner: {} });
    flushKept();
    await mounted?.unmount();
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').toContain('photos');
  });

  it('damaged or denied storage is simply nothing: the form opens blank and nothing throws', async () => {
    globalThis.localStorage?.setItem('fy:agenda:kept', '{not json');
    const { root } = await draw(yesno(), { owner: {} });
    expect(text(root, '[data-item-count]')).toBe('0 of 1 answered');
  });
});

describe('a changed label alone is named (read 4, point 1)', () => {
  const labelled = (label: string) =>
    roundOf(
      {
        type: 'long-form',
        need: 'Answer if you wish.',
        leftOut: [],
        tabs: [],
        sections: [{ id: 'photos', title: 'Old photos', body: '' }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label }] },
    );

  it('his Yes goes and the sentence names the question, with the title and the body the same', async () => {
    const owner = {};
    const { root } = await draw(labelled('Delete them all?'), { owner });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
    await rerender(
      <Both
        daemon="fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        disabled={false}
        onAnswer={() => {}}
        onTick={async () => {}}
        owner={owner}
        pressed={null}
        read={labelled('Keep them all?')}
        renderTopicTab={() => null}
      />,
    );
    expect(text(root, '[data-item-count]')).toBe('0 of 1 answered');
    expect(text(root, '[data-item-questions-changed]')).toContain('Old photos');
  });
});

describe('his long text is never gone for good (read 3, block 2)', () => {
  const story = (title: string, body: string, tabs: unknown[] = [], keep = true) =>
    roundOf(
      {
        type: 'long-form',
        need: 'Tell it if you like.',
        leftOut: [],
        tabs,
        sections: keep ? [{ id: 'story', title, body }] : [{ id: 'other', title: 'Another one', body: '' }],
        ticks: { round: 1, done: {} },
      },
      {
        type: 'form',
        fields: keep
          ? [{ id: 'story', type: 'text', label: title }]
          : [{ id: 'other', type: 'yesno', label: 'Another one' }],
      },
    );
  const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const parts = (read: AgendaRound, owner: object) => (
    <Both
      daemon={DAEMON}
      disabled={false}
      onAnswer={() => {}}
      onTick={async () => {}}
      owner={owner}
      pressed={null}
      read={read}
      renderTopicTab={() => null}
    />
  );
  const write = async (root: HTMLElement, words: string): Promise<void> => {
    await typeInto(
      root.querySelector('[data-section="story"] textarea, [data-section="story"] input') as HTMLTextAreaElement,
      words,
    );
    await spin();
  };
  const WORDS = 'The first week was long, and the third day was the best one.';
  /** A reworded question keeps his words in its own field (Kirin, 2026-12-26: "why do we need to quote that?"), and says they are from before. */
  const inField = (root: ParentNode) => ({
    words: root.querySelector<HTMLTextAreaElement>('[data-section="story"] textarea')?.value,
    marked: root.querySelector('[data-section="story"] [data-from-before]') !== null,
    quoted: root.querySelector('[data-item-wrote]') !== null,
  });
  const STAYS = { words: WORDS, marked: true, quoted: false };

  it('a changed BODY: the text stays in its field, marked, counted, and nothing says it is gone', async () => {
    const owner = {};
    const { root } = await draw(story('How was the first week?', 'Tell it.'), { owner });
    await write(root, WORDS);
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
    await rerender(parts(story('How was the first week?', 'Tell it in a few lines.'), owner));
    expect(inField(root)).toEqual(STAYS);
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
    expect(root.querySelector('[data-item-questions-changed]')).toBeNull();
  });

  it('a changed TITLE (a typo fixed): the text stays in its field, marked', async () => {
    const owner = {};
    const { root } = await draw(story('How was the first wek?', 'Tell it.'), { owner });
    await write(root, WORDS);
    await rerender(parts(story('How was the first week?', 'Tell it.'), owner));
    expect(inField(root)).toEqual(STAYS);
  });

  it('after another tab and back, the text is still there', async () => {
    const owner = {};
    const tabs = [
      { id: 'notes', title: 'Notes', body: 'Why it changed.' },
      { id: 'costs', title: 'Costs', body: 'Ten a week.' },
    ];
    const { root } = await draw(story('How was the first week?', 'Tell it.', tabs), { owner });
    await write(root, WORDS);
    await rerender(parts(story('How was the first week?', 'Tell it again.', tabs), owner));
    expect(inField(root)).toEqual(STAYS);
    await click(root, '[data-item-tab="costs"]');
    await click(root, '[data-item-tab="notes"]');
    expect(root.textContent).toContain('Why it changed.');
    expect(inField(root)).toEqual(STAYS);
  });

  it('a question taken out: the text is shown at the end with the old title', async () => {
    const owner = {};
    const { root } = await draw(story('How was the first week?', 'Tell it.'), { owner });
    await write(root, WORDS);
    await rerender(parts(story('', '', [], false), owner));
    expect(text(root, '[data-item-wrote]')).toContain(WORDS);
    expect(text(root, '[data-item-wrote]')).toContain('How was the first week?');
  });

  it('after a reload (a new memory, the device’s storage) the text is still there', async () => {
    const owner = {};
    const { root } = await draw(story('How was the first week?', 'Tell it.'), { owner });
    await write(root, WORDS);
    await rerender(parts(story('How was the first week?', 'Tell it differently.'), owner));
    flushKept();
    await mounted?.unmount();
    const again = await draw(story('How was the first week?', 'Tell it differently.'), { owner: {} });
    expect(inField(again.root)).toEqual(STAYS);
  });
});

describe('what is kept on the device is one entry, written once he answered something (read 3, block 1)', () => {
  const photos = () =>
    roundOf(
      {
        type: 'long-form',
        need: 'Answer if you wish.',
        leftOut: [],
        tabs: [],
        sections: [{ id: 'photos', title: 'Old photos', body: '' }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] },
    );

  it('just looking writes nothing; answering writes ONE entry that holds the answers and the fingerprint', async () => {
    const { root } = await draw(photos(), { owner: {} });
    flushKept();
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').toBe('');
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    flushKept();
    const stored = JSON.parse(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '{}') as {
      kept: Record<string, unknown>;
    };
    expect(Object.keys(stored.kept)).toHaveLength(1);
  });

  it('lets entries older than 14 days go', async () => {
    const old = { text: 'x', at: Date.now() - 15 * 24 * 3_600_000 };
    globalThis.localStorage?.setItem('fy:agenda:kept', JSON.stringify({ format: 1, kept: { 'd/old/item/1': old } }));
    const { root } = await draw(photos(), { owner: {} });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    flushKept();
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').not.toContain('d/old/item/1');
  });
});

describe('an answer being applied keeps the draft (read 5)', () => {
  const photos = (state: string, answering?: true) => {
    const read = roundOf(
      {
        type: 'long-form',
        need: 'Answer if you wish.',
        leftOut: [],
        tabs: [],
        sections: [{ id: 'photos', title: 'Old photos', body: '' }],
        ticks: { round: 1, done: {} },
      },
      { type: 'form', fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }] },
    ) as AgendaRound & { answering?: boolean };
    (read as { state: string }).state = state;
    if (answering !== undefined) read.answering = answering;
    return read;
  };
  const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const parts = (read: AgendaRound, owner: object) => (
    <Both
      daemon={DAEMON}
      disabled={false}
      onAnswer={() => {}}
      onTick={async () => {}}
      owner={owner}
      pressed={null}
      read={read}
      renderTopicTab={() => null}
    />
  );

  it('answering, then open again (the raiser refused): the answers are still there', async () => {
    const owner = {};
    const { root } = await draw(photos('open'), { owner });
    const yes = [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );
    await interact(() => yes?.click());
    await spin();
    await rerender(parts(photos('open', true), owner));
    flushKept();
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').toContain('photos');
    await rerender(parts(photos('open'), owner));
    expect(text(root, '[data-item-count]')).toBe('1 of 1 answered');
  });
});
