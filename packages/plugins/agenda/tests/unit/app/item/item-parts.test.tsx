/**
 * THE PARTS OF THE NEW ITEM, drawn (plan 5): a to-do with ticks that show at once and go back with a sentence, a long form with its
 * answers under its questions, parts left out that leave no heading, and the three kinds of tab. Made-up words only.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { ReactNode } from 'react';
import { AgendaRoundWords } from '../../../../app/features/agenda/agenda-round.tsx';
import { ItemParts, type ItemPartsProps } from '../../../../app/features/agenda/item/item-parts.tsx';
import { isAgendaItemWorkSlotProps } from '../../../../contract/index.ts';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { DaemonResponseError } from '../../../../app/lib/agenda-call.ts';
import type { Tick } from '../../../../app/lib/item-page.ts';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';

ensureDom();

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

interface Spy {
  readonly ticks: Tick[];
  readonly answers: unknown[];
  fail: string | null;
  /** The machine says the step's words changed (409 ask_changed). */
  stale: boolean;
  stales: number;
}
const draw = async (
  read: AgendaRound,
  over: Partial<ItemPartsProps> = {},
): Promise<{ root: HTMLElement; spy: Spy }> => {
  const spy: Spy = { ticks: [], answers: [], fail: null, stale: false, stales: 0 };
  const props: ItemPartsProps = {
    read,
    daemon: 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    owner: {},
    disabled: false,
    pressed: null,
    onAnswer: (_round, reply) => void spy.answers.push(reply),
    onTick: async tick => {
      spy.ticks.push(tick);
      if (spy.stale) throw new DaemonResponseError(409, 'The step was rewritten.', 'ask_changed');
      if (spy.fail !== null) throw new DaemonResponseError(409, spy.fail);
    },
    onStale: () => {
      spy.stales += 1;
    },
    renderTopicTab: id => <p data-topic-tab={id}>topic page {id}</p>,
    ...over,
  };
  mounted = await mountShell(<ItemParts {...props} />);
  return { root: mounted.container, spy };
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
    await mounted?.render(
      <ItemParts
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

  it('the round words draw no about and no where for an item that leaves them out, and no background (the plain copy of need and tabs)', async () => {
    const read = roundOf(todoPage({ leftOut: ['about', 'where'] }), { type: 'got-it' });
    (read.agenda as { context: string }).context = '## Notes\n\nA copy of the tabs.';
    mounted = await mountShell(<AgendaRoundWords daemon="d" id="A9" round={read} />);
    const root = mounted.container;
    expect(root.querySelector('[data-ask-part="about"]')).toBeNull();
    expect(root.querySelector('[data-ask-part="where"]')).toBeNull();
    expect(root.querySelector('[data-ask-part="background"]')).toBeNull();
    expect(root.textContent).not.toContain('The garden needs a few chores.');
    expect(root.textContent).not.toContain('Two chores are left.');
  });

  it('the round words of an agenda with NO page are drawn exactly as before: about, background and where', async () => {
    const read = roundOf({}, { type: 'got-it' });
    (read as { page?: unknown }).page = undefined;
    (read.agenda as { context: string }).context = 'Some background.';
    mounted = await mountShell(<AgendaRoundWords daemon="d" id="A9" round={read} />);
    const root = mounted.container;
    expect(root.querySelector('[data-ask-part="about"]')).not.toBeNull();
    expect(root.querySelector('[data-ask-part="background"]')).not.toBeNull();
    expect(root.querySelector('[data-ask-part="where"]')).not.toBeNull();
    expect(root.textContent).toContain('The garden needs a few chores.');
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
    expect(text(root, '[data-section="colour"]')).toContain('Recommended');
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

  it('starts on Now and switches to a tab’s own text', async () => {
    const { root } = await draw(withTabs(TABS));
    expect([...root.querySelectorAll('[role="tab"]')].map(t => t.textContent)).toEqual([
      'Now',
      'Notes',
      'garden',
      'Spec of F12',
    ]);
    expect(root.querySelector('[data-step]')).not.toBeNull();
    await click(root, '[data-item-tab="notes"]');
    expect(root.textContent).toContain('Fern notes live here.');
    expect(root.querySelector('[data-step]')).toBeNull();
  });

  it('draws a from-topic tab through the topic page body it is handed, titled by the topic', async () => {
    const { root } = await draw(withTabs(TABS), { topicTabTitle: id => (id === 'garden' ? 'The garden' : undefined) });
    expect(root.querySelector('[data-item-tab="plants"]')?.textContent).toBe('The garden');
    await click(root, '[data-item-tab="plants"]');
    expect(root.querySelector('[data-topic-tab="garden"]')).not.toBeNull();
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
    const shell = {
      runtime: {
        surfaces: [],
        appHook: (): unknown => undefined,
        subscribe: () => () => undefined,
        version: () => 0,
        titleOf: (plugin: string) => plugin,
        blockedLine: () => undefined,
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
    } as never;
    const read = withTabs([
      { id: 'one', fromWork: 'spec', task: 'F12' },
      { id: 'two', fromWork: 'spec', task: 'F13' },
    ]);
    mounted = await mount(
      <ShellContext.Provider value={shell}>
        <RouterProvider>
          <ItemParts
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
});
