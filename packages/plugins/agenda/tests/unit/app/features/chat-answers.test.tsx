/**
 * THE ANSWERS ON THE CHAT'S MESSAGE BOX: while exactly ONE item of this ferret needs the owner and it takes one to three plain
 * answers, they stand on the box with the question over them, and one press answers without opening the item. Made-up words.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type ComposerQuoteTarget, registerComposerQuoteTarget } from '@ferretry/app';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { PageCoveredProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { AskFull, AskRow } from '../../../../contract/index.ts';
import type { ItemAtBox } from '../../../../app/features/agenda/chat-answers.tsx';
import { flushKept, KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { CLOSED_ITEMS_KEY } from '../../../../app/lib/closed-items.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import { createAgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { daemonFerretScope } from '../../../../app/shell.ts';
import { createAgendaLinePanel } from '../../../../app/views/agenda-line-panel.tsx';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  type AgendaTable,
  click,
  goTo,
  here,
  mountShell,
  spin,
  tableOf,
} from '../../../support/app/agenda-mount.tsx';
import { NO_RETRY_TIMERS } from '../../../support/app/outbox-no-retry.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const FERRET = 'ferret-1';
let clock: ManualClock;
let mounted: Mounted | null = null;
let release: (() => void) | undefined;
beforeEach(() => {
  clock = installManualClock();
  globalThis.localStorage.clear();
  goTo('/');
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  release?.();
  release = undefined;
  globalThis.localStorage.clear();
  clock.restore();
});

type Over = Partial<AskFull> & { raiser?: string };
/** "Tonight or Monday?", as the ferret asked it. */
const question = (n = 1, over: Over = {}): AskFull =>
  full(n, {
    type: 'choice',
    title: 'Tonight or Monday?',
    from: FERRET,
    raiser: FERRET,
    options: [{ label: 'Tonight' }, { label: 'Monday' }],
    version: 4,
    ...over,
  });
const listed = ({ id, type, title, from, raisedBy, waiting }: AskFull): AskRow =>
  row(Number(id.slice(1)), { type, title, from, raisedBy, waiting });

/** An agenda item in its round. */
const roundOf = (over: Record<string, unknown> = {}, action: Record<string, unknown> = {}) => {
  const asked = {
    type: 'choice',
    options: [
      { id: 'tonight', label: 'Tonight' },
      { id: 'monday', label: 'Monday' },
    ],
    recommended: 'monday',
    ...action,
  };
  return {
    id: 'A1',
    etag: 'etag-1',
    state: 'open',
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      premise: 'p',
      context: '',
      whereWeAre: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: asked }],
    },
    action: asked,
    ...over,
  };
};

interface World {
  readonly table: AgendaTable;
  readonly sent: { readonly route: string; readonly body: unknown }[];
  readonly say: (index: number, refusal?: { status: number; code: string; message: string }) => Promise<void>;
  readonly list: (...asks: AskFull[]) => void;
  readonly changed: (ask?: string) => void;
}
/** A machine whose answer to a press waits until the row gives it. */
const worldOf = (asks: readonly AskFull[], next: string | null = null): World => {
  const world = askWorld({ '': page(asks.map(listed), next) });
  for (const each of asks) world.daemon.asks[each.id] = each;
  const table = tableOf(world, DAEMON);
  const waits: ((refusal?: { status: number; code: string; message: string }) => void)[] = [];
  const sent: { route: string; body: unknown }[] = [];
  const call = table.runtime.client.call;
  table.runtime.client.call = (async (route: string, init: { body?: unknown } = {}) => {
    if (!route.startsWith('POST ')) return await call.call(table.runtime.client, route as never, init as never);
    sent.push({ route, body: init.body });
    return await new Promise((resolve, reject) =>
      waits.push(refusal =>
        refusal === undefined ? resolve({ ok: true }) : reject(Object.assign(new Error(refusal.message), refusal)),
      ),
    );
  }) as never;
  return {
    table,
    sent,
    say: async (index, refusal) => {
      await interact(() => waits[index]?.(refusal));
      await spin();
    },
    list: (...rows) => {
      world.daemon.pages[''] = page(rows.map(listed));
      for (const each of rows) world.daemon.asks[each.id] = each;
      world.changed();
    },
    changed: ask => world.changed(ask),
  };
};

type AtBox = Parameters<ItemAtBox>[0];
/** The chat's foot as Conversation draws it: the panel, the answers' place, the box and its row. `item`: the box of an opened item, which keeps no such place. */
const draw = async (
  { table }: Pick<World, 'table'>,
  {
    covered = false,
    item = false,
    itemAtBox,
  }: { covered?: boolean; item?: boolean; itemAtBox?: (item: AtBox | undefined) => void } = {},
): Promise<HTMLElement> => {
  const Panel = createAgendaLinePanel(table.runtime);
  mounted = await mountShell(
    <PageCoveredProvider value={covered}>
      <div>
        <div data-beside="" />
        <div className="fy-chat-input">
          <Panel {...({ subject: FERRET, itemAtBox } as unknown as PanelProps)} />
          {item ? null : <div data-dock-place="chat-answers" />}
          <textarea aria-label="Message" />
          <span data-dock-place="agenda" />
        </div>
      </div>
    </PageCoveredProvider>,
    AGENDA_SCREENS,
  );
  await spin();
  return mounted.container;
};
/** The chat's own box, as Conversation publishes it: every way into it is counted. */
const boxOf = (state: {
  draft: string;
  begun?: number;
  more?: boolean;
  extras?: { words: string } | { wait: string };
  messageWith?: ComposerQuoteTarget['messageWith'];
}) => {
  const touched: string[] = [];
  const target: ComposerQuoteTarget = {
    ...daemonFerretScope({ daemonId: DAEMON }, FERRET),
    draft: () => state.draft,
    begunAt: () => state.begun,
    holdsMore: () => state.more === true,
    extras: () => {
      touched.push('extras');
      return state.extras ?? { wait: 'A file is still on its way.' };
    },
    clearExtras: () => {
      state.more = false;
      touched.push('clearExtras');
    },
    ...(state.messageWith === undefined ? {} : { messageWith: state.messageWith }),
    replaceDraft: (next, options) => {
      state.draft = next;
      // Never the caret: he answers with a press, and the keyboard of a phone stays where it was.
      touched.push(options?.focus === false ? 'replaceDraft' : 'replaceDraft and focus');
    },
  };
  release = registerComposerQuoteTarget(target);
  return touched;
};

/** The words that went with the first answer. */
const noteOf = ({ sent }: Pick<World, 'sent'>): unknown =>
  (sent[0]?.body as { readonly note?: string } | undefined)?.note;

const strip = (root: ParentNode) => root.querySelector('[data-chat-answers]');
const labels = (root: ParentNode) =>
  [...root.querySelectorAll('[data-chat-answers] .fy-dock-answer__label')].map(each => each.textContent);
const refusedWords = (root: ParentNode) => root.querySelector('[data-chat-answers-refused] span')?.textContent;
const answer = (key: string) => `[data-answer="${key}"]`;
const CLOSED = { status: 409, code: 'closed', message: 'Answered on another device.' };
const CHANGED = { status: 409, code: 'ask_changed', message: 'It changed.' };

describe('the answers on the chat’s box', () => {
  it('stand there with the question over them, and one press sends that answer alone, under the version it was drawn from', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    expect(root.querySelector('[data-dock-place="chat-answers"] [data-chat-answers]')).not.toBeNull();
    expect(strip(root)?.querySelector('.fy-chat-answers__title')?.textContent).toBe('Tonight or Monday?');
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    await click(root, answer('choice-0'));
    expect(world.sent).toEqual([
      {
        route: 'POST /v1/ferrets/:ferretId/agenda',
        body: {
          action: 'resolve',
          id: 'A1',
          askVersion: 4,
          response: { kind: 'multiple-choice', choice: 'Tonight' },
        },
      },
    ]);
    expect(strip(root), 'gone at the press').toBeNull();
    world.list();
    await world.say(0);
    expect(strip(root)).toBeNull();
    expect(refusedWords(root)).toBeUndefined();
    expect(here(), 'nothing was opened').toBe('/');
  });

  it('answer an agenda item under the etag of the round that was drawn, with the ferret’s pick marked', async () => {
    const world = worldOf([question(1, { type: 'agenda', options: undefined })]);
    world.table.world.daemon.agendas.A1 = roundOf();
    const root = await draw(world);
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    expect(root.querySelector(answer('monday'))?.hasAttribute('data-recommended')).toBe(true);
    await click(root, answer('tonight'));
    expect(world.sent).toEqual([
      {
        route: 'POST /v1/agendas/:id/answer',
        body: { etag: 'etag-1', reply: { type: 'choice', choice: 'tonight' } },
      },
    ]);
  });

  it('are not there while a spec on the item waits for its yes: no Got it puts the item away', async () => {
    const item = question(1, { type: 'agenda', title: 'The shop page is slow', options: undefined });
    const world = worldOf([item]);
    const { agendas } = world.table.world.daemon;
    const act = { id: 'A3', kind: 'spec', thing: 'F1', version: 1, asked: 1, title: 'Approve the spec: The map' };
    const GOT_IT = { type: 'got-it', options: undefined, recommended: undefined };
    agendas.A1 = roundOf({ hung: [{ ...act, state: 'open' }] }, GOT_IT);
    const root = await draw(world);
    expect(root.querySelector('[data-chat-answers]')).toBeNull();
    agendas.A1 = roundOf({ hung: [{ ...act, state: 'ended', ended: { said: 'yes', words: 'Approve' } }] }, GOT_IT);
    world.list({ ...item, version: 5 });
    await spin();
    expect(root.querySelector('[data-answer="got-it"]')).not.toBeNull();
  });

  it('are not there while a Request on the item waits either, and words in the box are words about it', async () => {
    const item = question(1, { type: 'agenda', title: 'The shop page is slow', options: undefined });
    const world = worldOf([item]);
    const { agendas } = world.table.world.daemon;
    const GOT_IT = { type: 'got-it', options: undefined, recommended: undefined };
    agendas.A1 = roundOf({ requests: [{ id: 'A3', state: 'open' }] }, GOT_IT);
    const root = await draw(world);
    expect(root.querySelector('[data-chat-answers]')).toBeNull();
    const ended = { said: 'yes', at: '2026-12-09T23:14:00.000Z', by: 'device:phone' };
    agendas.A1 = roundOf({ requests: [{ id: 'A3', state: 'ended', ended }] }, GOT_IT);
    world.list({ ...item, version: 5 });
    await spin();
    expect(root.querySelector('[data-answer="got-it"]')).not.toBeNull();
  });

  it('open the item from the question’s line, and answer nothing by it', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    const line = root.querySelector<HTMLElement>('[data-chat-answers-open]');
    expect(line?.textContent).toBe('Tonight or Monday?, open it');
    await click(root, '[data-chat-answers-open]');
    expect(here()).toMatch(/\/agenda\/ferret-1\/A1(\?|$)/u);
    expect(world.sent).toEqual([]);
  });

  it('say "Details" on the question’s line when an answer’s meaning is written in the item, and only then', async () => {
    const plain = await draw(worldOf([question()]));
    expect(plain.querySelector('[data-chat-answers-details]')).toBeNull();
    await mounted?.unmount();
    const told = question(1, {
      options: [{ label: 'Tonight' }, { label: 'Monday', description: 'The old lamps burn one day longer.' }],
    });
    const root = await draw(worldOf([told]));
    expect(root.querySelector('[data-chat-answers-open] [data-chat-answers-details]')?.textContent).toBe('Details');
    expect(root.querySelector('[data-chat-answers-open]')?.textContent, 'its spoken name').toBe(
      'Tonight or Monday? Details, open it',
    );
    await mounted?.unmount();
    const world = worldOf([question(1, { type: 'agenda', options: undefined })]);
    world.table.world.daemon.agendas.A1 = roundOf(
      {},
      { options: [{ id: 'tonight', label: 'Tonight', detail: 'The invented lamps are off.' }] },
    );
    expect((await draw(world)).querySelector('[data-chat-answers-details]')).not.toBeNull();
  });

  it('fold away while the box and they do not both fit, and come back, new again, when they do', async () => {
    const RealObserver = globalThis.ResizeObserver;
    const heights: Record<string, number> = { chat: 480, foot: 460, part: 200, content: 200, beside: 0 };
    const kind = (each: Element): string =>
      each.classList.contains('fy-chat-input')
        ? 'foot'
        : each.classList.contains('fy-chat-answers__part')
          ? 'part'
          : each.classList.contains('fy-chat-answers__content')
            ? 'content'
            : each.querySelector('.fy-chat-input') === null
              ? 'beside'
              : 'chat';
    const measured = ['offsetHeight', 'clientHeight'] as const;
    const real = measured.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    for (const name of measured)
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get(this: HTMLElement) {
          return heights[kind(this)] ?? 0;
        },
      });
    const watching = new Set<() => void>();
    globalThis.ResizeObserver = class {
      readonly #tell: () => void;
      constructor(tell: () => void) {
        this.#tell = tell;
      }
      observe(): void {
        watching.add(this.#tell);
      }
      unobserve(): void {}
      disconnect(): void {
        watching.delete(this.#tell);
      }
    } as unknown as typeof ResizeObserver;
    const now = async (next: Record<string, number>): Promise<void> => {
      Object.assign(heights, next);
      await interact(() => {
        for (const tell of [...watching]) tell();
      });
    };
    try {
      const world = worldOf([question()]);
      const root = await draw(world);
      const folded = () => root.querySelector('.fy-chat-answers__part')?.hasAttribute('data-folded');
      const line = () => root.querySelector('[data-chat-answers-open]')?.textContent;
      expect(folded(), '460 of 480 px').toBe(false);
      await now({ foot: 540 });
      expect(folded(), 'a file came into the box').toBe(true);
      expect(line()).toBe('Tonight or Monday? Answer, open it');
      await now({ foot: 340, part: 0 });
      expect(folded(), 'folded, the foot is lower, and they would still not fit').toBe(true);
      await now({ foot: 280 });
      expect(folded(), '280 and their 200 are exactly the screen').toBe(false);
      expect(line()).toBe('Tonight or Monday?, open it');
      expect(root.querySelector('[data-chat-answers] [data-fresh]'), 'too new to touch').not.toBeNull();
      await now({ foot: 480, part: 200, beside: 40 });
      expect(folded(), 'a bar beside the foot takes its share').toBe(true);
      expect(world.sent).toEqual([]);
    } finally {
      await mounted?.unmount();
      mounted = null;
      globalThis.ResizeObserver = RealObserver;
      for (const [index, name] of measured.entries()) {
        const was = real[index];
        if (was === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
        else Object.defineProperty(HTMLElement.prototype, name, was);
      }
    }
  });

  it('are not drawn in the box of an opened item', async () => {
    const root = await draw(worldOf([question()]), { item: true });
    expect(strip(root)).toBeNull();
  });
});

describe('no answers in the chat', () => {
  const never: readonly (readonly [string, AskFull, unknown?])[] = [
    ['a permission', question(1, { type: 'permission', options: undefined })],
    ['a merge', question(1, { type: 'yesno', raisedBy: 'daemon', raiser: 'git-accounts', raiseKey: 'merge-press:1' })],
    ['a GitHub command', question(1, { raisedBy: 'daemon', raiser: 'git-accounts', raiseKey: 'gh-ask:1' })],
    ['"Keep going on its own"', question(1, { raisedBy: 'daemon', raiser: 'board', raiseKey: 'board.autonomy:F1' })],
    // The right alone decides here: everything else about these three is a ferret's own plain question.
    ['the right to merge, by Asks’ own list', question(1, { raiser: 'git-accounts', raiseKey: 'merge-press:1' })],
    ['the right of a GitHub command, by Asks’ own list', question(1, { raiser: 'git-accounts', raiseKey: 'gh-ask:1' })],
    ['the right to go on alone, by Asks’ own list', question(1, { raiser: 'board', raiseKey: 'board.autonomy:F1' })],
    ['any other question of a part of the program', question(1, { raisedBy: 'daemon', raiser: 'warden' })],
    ['a Request', question(1, { request: 'own' })],
    ['a password', question(1, { type: 'input', options: undefined })],
    ['a form', question(1, { type: 'form', options: undefined })],
    ['an answer in words', question(1, { type: 'reply', options: undefined })],
    ['a review whose No needs words', question(1, { type: 'review', options: undefined })],
    ['four choices', question(1, { options: ['a', 'b', 'c', 'd'].map(label => ({ label })) })],
    [
      'an answer whose detail says that it deletes something',
      question(1, { options: [{ label: 'Tonight', description: 'The old folder is deleted.' }, { label: 'Monday' }] }),
    ],
    [
      'a round that says it deletes something after the answer',
      question(1, { type: 'agenda' }),
      roundOf({
        agenda: {
          ...roundOf().agenda,
          rounds: [{ action: roundOf().action, after: 'On a yes I delete the old branch for good.' }],
        },
      }),
    ],
    [
      'a round whose question says so, under a title that does not',
      question(1, { type: 'agenda' }),
      roundOf({ page: { type: 'choice', need: 'Shall I delete the old branch?' } }),
    ],
    [
      'a round whose card Risk says so, and nothing else does',
      question(1, { type: 'agenda' }),
      roundOf({
        page: {
          type: 'choice',
          need: 'Pick one.',
          overview: [
            { label: 'Context', text: 'A gate.' },
            { label: 'Risk', text: 'The old branch is deleted for good.' },
          ],
        },
      }),
    ],
    ['a form round', question(1, { type: 'agenda' }), roundOf({ action: { type: 'form', fields: [] } })],
    [
      'a round with four choices',
      question(1, { type: 'agenda' }),
      roundOf({}, { options: ['a', 'b', 'c', 'd'].map(id => ({ id, label: id })) }),
    ],
    [
      'a yes with a word to type',
      question(1, { type: 'agenda' }),
      roundOf({ request: { yes: [], match: { yes: 'tonight', text: 'delete' } } }),
    ],
    ['a to-do', question(1, { type: 'agenda' }), roundOf({ page: { type: 'todo' }, action: { type: 'got-it' } })],
    ['a round that is being taken', question(1, { type: 'agenda' }), roundOf({ answering: true })],
    ['a round that could not be read', question(1, { type: 'agenda' })],
    ['an item closed meanwhile', question(1, { state: 'answered' })],
  ];
  for (const [name, ask, round] of never)
    it(`for ${name}`, async () => {
      const world = worldOf([ask]);
      if (round !== undefined) world.table.world.daemon.agendas.A1 = round;
      // The list still says that it waits: what the item itself says decides.
      if (ask.state !== 'open') world.table.world.daemon.pages[''] = page([row(1, { type: 'choice' })]);
      const root = await draw(world);
      expect(strip(root)).toBeNull();
      expect(root.querySelector('[data-answer]')).toBeNull();
    });

  it('for two waiting items; one that rests beside it does not count', async () => {
    const world = worldOf([question(1), question(2)]);
    const root = await draw(world);
    expect(strip(root)).toBeNull();
    world.list(question(1), question(2, { waiting: 'snoozed' }));
    await spin();
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
  });

  it('any more when a second item arrives, so nobody answers the wrong one', async () => {
    const world = worldOf([question(1)]);
    const root = await draw(world);
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    world.list(question(1), question(2));
    await spin();
    expect(strip(root)).toBeNull();
  });

  it('for a list that is cut short, which does not know that this is the only one', async () => {
    const world = worldOf([question()], 'more');
    world.table.world.daemon.pages.more = page([], 'more');
    expect(strip(await draw(world))).toBeNull();
  });
});

describe('one press, one answer', () => {
  it('a double press sends one', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    const button = root.querySelector<HTMLElement>(answer('choice-0'));
    const other = root.querySelector<HTMLElement>(answer('choice-1'));
    await interact(() => {
      button?.click();
      button?.click();
      other?.click();
    });
    await spin();
    expect(world.sent).toHaveLength(1);
  });

  it('answered on another device first: the machine says so, and the line stays though the item is gone, until it is closed', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    world.list();
    await world.say(0, CLOSED);
    expect(strip(root)).toBeNull();
    expect(refusedWords(root)).toBe('Your answer to “Tonight or Monday?” was not taken. Answered on another device.');
    await click(root, '[data-chat-answers-refused] button');
    expect(refusedWords(root)).toBeUndefined();
    expect(world.sent, 'nothing was sent again').toHaveLength(1);
  });

  it('changed meanwhile: the new answers stand there with the reason, take no touch at first, and nothing is sent by itself', async () => {
    const world = worldOf([question(1, { type: 'agenda', options: undefined })]);
    world.table.world.daemon.agendas.A1 = roundOf();
    const root = await draw(world);
    await click(root, answer('tonight'));
    world.table.world.daemon.agendas.A1 = roundOf(
      { etag: 'etag-2' },
      { options: [{ id: 'friday', label: 'Friday' }], recommended: undefined },
    );
    await world.say(0, CHANGED);
    expect(labels(root)).toEqual(['Friday']);
    expect(refusedWords(root)).toContain('did not count: this changed in the meantime');
    expect(root.querySelector('[data-fresh]')?.hasAttribute('inert')).toBe(true);
    await interact(() => clock.advance(550));
    expect(root.querySelector('[data-fresh]')).toBeNull();
    expect(world.sent).toHaveLength(1);
    await click(root, answer('friday'));
    expect(world.sent[1]?.body).toEqual({ etag: 'etag-2', reply: { type: 'choice', choice: 'friday' } });
    expect(refusedWords(root), 'the next press takes the old reason away').toBeUndefined();
  });

  it('asked something else after an answer that was refused: that press sends nothing either', async () => {
    const world = worldOf([question(1, { type: 'agenda', options: undefined })]);
    world.table.world.daemon.agendas.A1 = roundOf();
    const root = await draw(world);
    await interact(() => clock.advance(5_000));
    await click(root, answer('tonight'));
    await world.say(0, { status: 403, code: 'forbidden', message: 'This device may not answer.' });
    // The answers left at the press and are back now, so their time began anew.
    await interact(() => clock.advance(5_000));
    const asked = roundOf({ etag: 'etag-2' });
    world.table.world.daemon.agendas.A1 = { ...asked, agenda: { ...asked.agenda, premise: 'Sell it?' } };
    world.list(question(1, { type: 'agenda', options: undefined, version: 2 }));
    await spin(30);
    await interact(() => clock.advance(8_000));
    await click(root, answer('tonight'));
    expect(world.sent).toHaveLength(1);
    expect(refusedWords(root)).toContain('This changed while you had it open. Look again, then answer.');
  });

  it('asked something else since it was drawn: the first press sends nothing and says why, the next one counts', async () => {
    const world = worldOf([question(1, { type: 'agenda', options: undefined })]);
    world.table.world.daemon.agendas.A1 = roundOf();
    const root = await draw(world);
    await interact(() => clock.advance(5_000));
    const asked = roundOf({ etag: 'etag-2' });
    world.table.world.daemon.agendas.A1 = { ...asked, agenda: { ...asked.agenda, premise: 'Sell it?' } };
    world.list(question(1, { type: 'agenda', options: undefined, version: 2 }));
    await spin(30);
    await interact(() => clock.advance(8_000));
    await click(root, answer('tonight'));
    expect(world.sent).toEqual([]);
    expect(refusedWords(root)).toContain('This changed while you had it open. Look again, then answer.');
    await interact(() => clock.advance(600));
    await click(root, answer('tonight'));
    expect(world.sent[0]?.body).toEqual({ etag: 'etag-2', reply: { type: 'choice', choice: 'tonight' } });
  });

  it('refused: the buttons are back, and it says why', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-1'));
    await world.say(0, { status: 403, code: 'forbidden', message: 'This device may not answer.' });
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    expect(root.querySelector<HTMLButtonElement>(answer('choice-0'))?.disabled).toBe(false);
    expect(refusedWords(root)).toBe('Your answer to “Tonight or Monday?” was not taken. This device may not answer.');
  });

  it('refused while an item stands over the chat: the reason waits until the chat is seen again', async () => {
    const world = worldOf([question()]);
    const { answers } = world.table.runtime;
    const posted = await answers.post(DAEMON as never, question(), {
      route: 'act',
      body: { action: 'dismiss', id: 'A1' },
    } as never);
    posted.outcome.catch(() => undefined);
    const root = await draw(world, { covered: true });
    await world.say(0, { status: 403, code: 'forbidden', message: 'This device may not answer.' });
    expect(refusedWords(root)).toBeUndefined();
    expect(answers.refusalOf(DAEMON as never, 'A1'), 'kept for the screen on top').toBeDefined();
    await mounted?.unmount();
    const seen = await draw(world);
    expect(refusedWords(seen)).toContain('This device may not answer.');
    expect(answers.refusalOf(DAEMON as never, 'A1')).toBeUndefined();
  });
});

describe('a device that keeps nothing', () => {
  const forgetful = (asks: readonly AskFull[]): World => {
    const world = worldOf(asks);
    const { runtime, store } = world.table;
    const answers = new AgendaAnswers(
      store,
      () => runtime.client,
      () => undefined,
      { backend: new MemoryAgendaOutboxBackend(false), locks: null, ...NO_RETRY_TIMERS },
    );
    const again = createAgendaRuntime(runtime.client, store, answers, {
      now: () => Date.now(),
      schedule: () => () => undefined,
    });
    return { ...world, table: { ...world.table, runtime: again } };
  };

  it('keeps the buttons, busy, until the machine has the answer', async () => {
    const world = forgetful([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    expect(root.querySelector<HTMLButtonElement>(answer('choice-1'))?.disabled).toBe(true);
    await click(root, answer('choice-1'));
    expect(world.sent).toHaveLength(1);
    world.list();
    await world.say(0);
    expect(strip(root)).toBeNull();
    expect(refusedWords(root)).toBeUndefined();
  });

  it('gives them back with the reason when it was refused, and says so when nobody knows', async () => {
    const world = forgetful([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    await world.say(0, { status: 403, code: 'forbidden', message: 'This device may not answer.' });
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    expect(refusedWords(root)).toContain('This device may not answer.');
    await click(root, answer('choice-0'));
    await world.say(1, { status: 409, code: 'outcome_unknown', message: 'unknown' });
    expect(refusedWords(root)).toBe(
      'Not sure your answer to “Tonight or Monday?” arrived. Look at it before you try again.',
    );
  });
});

describe('what stands in the box', () => {
  it('goes with the answer, and the box is empty once the answer is on this device', async () => {
    const state = { draft: 'and buy bread' };
    const touched = boxOf(state);
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    expect(world.sent).toHaveLength(1);
    expect(noteOf(world)).toBe('and buy bread');
    await world.say(0);
    expect(world.sent).toHaveLength(1);
    expect(state.draft).toBe('');
    expect(touched).toEqual(['replaceDraft']);
  });

  it('too long for an answer: the press counts, and the words follow it as one message once the machine has it', async () => {
    const words = 'x'.repeat(2_050);
    const followed: string[] = [];
    const pressed: unknown[] = [];
    boxOf({
      draft: words,
      messageWith: ({ choice }) => {
        pressed.push(choice);
        return () => void followed.push(words);
      },
    });
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    expect(world.sent).toHaveLength(1);
    expect(noteOf(world)).toBeUndefined();
    expect([pressed, followed]).toEqual([['Tonight'], []]);
    await world.say(0);
    await spin();
    expect(followed).toEqual([words]);
    expect(refusedWords(root)).toBeUndefined();
  });

  it('what was typed after the press stays: only the words that went leave the box', async () => {
    const state = { draft: 'and buy bread' };
    boxOf(state);
    const world = worldOf([question()]);
    const root = await draw(world);
    await interact(() => {
      root.querySelector<HTMLButtonElement>(answer('choice-0'))?.click();
      state.draft = 'and buy bread, and milk';
    });
    await spin();
    expect(noteOf(world)).toBe('and buy bread');
    await world.say(0);
    expect(state.draft).toBe('and buy bread, and milk');
  });

  it('an answer that is refused puts the words back, before what was typed since, and once', async () => {
    const state = { draft: 'and buy bread' };
    const touched = boxOf(state);
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    state.draft = 'and milk';
    await world.say(0, CLOSED);
    expect(refusedWords(root)).toContain('was not taken');
    expect(state.draft).toBe('and buy bread\n\nand milk');
    expect(touched.filter(each => each === 'replaceDraft and focus')).toEqual([]);
    flushKept();
    expect(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '').not.toContain('bread');
  });

  it('a file goes along by its name; one that is still on its way holds the press and says so', async () => {
    const wait = { draft: '', more: true };
    boxOf(wait);
    let world = worldOf([question()]);
    let root = await draw(world);
    await click(root, answer('choice-0'));
    expect(world.sent).toEqual([]);
    expect(refusedWords(root)).toContain('A file is still on its way.');
    await mounted?.unmount();
    release?.();

    const ready = { draft: 'this one', more: true, extras: { words: '%attachment:a1' } };
    const touched = boxOf(ready);
    world = worldOf([question()]);
    root = await draw(world);
    await click(root, answer('choice-0'));
    expect(noteOf(world)).toBe('this one\n\n%attachment:a1');
    expect(ready).toMatchObject({ draft: '', more: false });
    expect(touched).toContain('clearExtras');
  });

  it('never cut: the press is held, says why, and the words stay', async () => {
    const state = { draft: 'x'.repeat(2_050) };
    boxOf(state);
    const world = worldOf([question()]);
    const root = await draw(world);
    await click(root, answer('choice-0'));
    expect(world.sent).toEqual([]);
    expect(refusedWords(root)).toContain('2 characters too long');
    expect(state.draft).toHaveLength(2_050);
  });

  it('keeps the caret: a press on an answer takes no focus from it, and no key in the box answers', async () => {
    const world = worldOf([question()]);
    const root = await draw(world);
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    field.focus();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await interact(() => root.querySelector(answer('choice-0'))?.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
    for (const key of ['Enter', '1', 't', ' '])
      await interact(() => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    await interact(() =>
      root.querySelector(answer('choice-0'))?.dispatchEvent(new Event('touchmove', { bubbles: true })),
    );
    expect(world.sent).toEqual([]);
  });
});

describe('what is typed in the chat’s box', () => {
  /** The chat with these items waiting (each an agenda item in its round, unless `rounds` says otherwise), its box and what the box is told. */
  const over = async (
    state: { draft: string; begun?: number; more?: boolean },
    asks: readonly AskFull[] = [question(1, { type: 'agenda', options: undefined })],
    rounds: Readonly<Record<string, unknown>> = {},
    next: string | null = null,
  ) => {
    boxOf(state);
    const world = worldOf(asks, next);
    for (const { id, type } of asks) if (type === 'agenda') world.table.world.daemon.agendas[id] = roundOf({ id });
    Object.assign(world.table.world.daemon.agendas, rounds);
    const told: AtBox[] = [];
    const root = await draw(world, { itemAtBox: item => void told.push(item) });
    const send = async () => {
      await interact(() => told.at(-1)?.answer?.send());
      await spin();
    };
    /** By hand, here: the box knows when its first letter came. */
    const type = async (words: string) => {
      clock.advance(1);
      if (words === '') state.begun = undefined;
      else if (state.draft === '') state.begun = performance.now(); // not-a-budget: the moment the first letter was typed
      state.draft = words;
      await settle();
    };
    /** What was asked for has come, and stands in what the box is told. */
    const settle = async () => {
      await spin();
      await interact(() => clock.advance(100));
      await spin();
    };
    return { world, root, told, send, type, settle };
  };
  const takes = (told: readonly AtBox[], words: string): boolean => told.at(-1)?.answer?.takes(words) === true;
  const DOOR = 'POST /v1/agendas/:id/answer';
  /** The words are the answer of the item. */
  const asAnswer = (text: string, etag = 'etag-1') => [{ route: DOOR, body: { etag, reply: { type: 'words', text } } }];
  /** They press nothing: its buttons stay, the item goes with them, and its ferret has the turn. */
  const withItem = (more: string, etag = 'etag-1') => [{ route: DOOR, body: { more, etag } }];
  const agenda = (n: number, over: Over = {}) => question(n, { type: 'agenda', options: undefined, ...over });
  const CHOICES = [
    { id: 'tonight', label: 'Tonight' },
    { id: 'monday', label: 'Monday' },
  ];

  it('is the reply to the one item whose question stands there: the words go to its round, once, and the box is empty', async () => {
    const state = { draft: '' };
    const { world, told, send, type } = await over(state);
    expect(told.at(-1)).toMatchObject({
      title: 'Tonight or Monday?',
      about: [{ item: { id: 'A1', questions: [{ choices: CHOICES }] } }],
    });
    expect(() => told.at(-1)?.answer?.send(), 'nothing to send').toThrow('Write your answer first.');
    await type('Neither, please');
    expect([takes(told, 'Neither, please'), takes(told, 'x'.repeat(16_001))]).toEqual([true, false]);
    await send();
    expect(world.sent).toEqual([
      {
        route: 'POST /v1/agendas/:id/answer',
        body: { etag: 'etag-1', reply: { type: 'words', text: 'Neither, please' } },
      },
    ]);
    expect(state.draft).toBe('');
    expect(told.at(-1), 'gone at the send: the box is the chat’s again').toBeUndefined();
  });

  it('known to be older than the item it is no reply to it: a plain message, and the question stays where it is', async () => {
    const begun = performance.now(); // not-a-budget: the moment the first letter was typed
    clock.advance(1);
    const { world, root, told, type } = await over({ draft: 'and fix the typo', begun }, [agenda(2)]);
    await type('and fix the typo in the footer');
    expect(told.at(-1)?.older?.()).toBe(true);
    expect(world.sent).toEqual([]);
    expect(labels(root)).toEqual(['Tonight', 'Monday']);
    // What he writes once the box was empty is a reply to it.
    await type('');
    await type('Monday');
    expect(told.at(-1)?.older?.()).toBe(false);
  });

  it('that stood in the box before anybody knows when goes with the item and presses nothing: the question leaves the box, and no line stands over it', async () => {
    const state = { draft: 'yes, do it' };
    const { world, root, told, type, send } = await over(state, [agenda(2)]);
    expect(told.at(-1)?.about).toMatchObject([{ item: { id: 'A2', questions: [{ choices: CHOICES }] } }]);
    // Its first word was mended: they are still the words from before.
    await type('Do it, yes');
    expect(told.at(-1)?.older?.()).toBe(false);
    expect(root.textContent).not.toMatch(/arrow|goes with|to the chat/iu);
    await send();
    expect(world.sent).toEqual(withItem('Do it, yes'));
    expect(state.draft).toBe('');
    expect(told.at(-1), 'it is with the ferret now').toBeUndefined();
    expect(strip(root)).toBeNull();
  });

  it('is the answer again when the box was empty in between', async () => {
    const { world, type, send } = await over({ draft: 'yes, do it' }, [agenda(2)]);
    await type('');
    await type('Monday');
    await send();
    expect(world.sent).toEqual(asAnswer('Monday'));
  });

  it('presses nothing when nobody knows when it was begun: words from another device, or a box that came after the item', async () => {
    for (const late of [false, true]) {
      const state: { draft: string; begun?: number } = { draft: '' };
      const { world, send } = await over(state, [agenda(2)]);
      if (late) {
        release?.();
        release = undefined;
        boxOf({ draft: 'yes, do it' });
      } else state.draft = 'yes, do it';
      await spin();
      await send();
      expect(world.sent, late ? 'a box that came later' : 'another device wrote it').toEqual(withItem('yes, do it'));
      await mounted?.unmount();
      release?.();
      release = undefined;
    }
  });

  it('is a plain message when its question changed under the words; words begun under the new one answer that', async () => {
    for (const anew of [false, true]) {
      const { world, told, type, send } = await over({ draft: '' }, [agenda(3)]);
      await type('Monday');
      clock.advance(1);
      world.table.world.daemon.agendas.A3 = roundOf({ id: 'A3', etag: 'etag-2' }, { recommended: 'tonight' });
      world.list(agenda(3, { title: 'Both days?', version: 5 }));
      await spin();
      if (anew) {
        await type('');
        await type('Both');
        await send();
      }
      expect(told.at(-1)?.older?.()).toBe(anew ? undefined : true);
      expect(world.sent).toEqual(anew ? asAnswer('Both', 'etag-2') : []);
      await mounted?.unmount();
      release?.();
      release = undefined;
    }
  });

  const formRound = {
    type: 'form',
    fields: [{ id: 'bed', label: 'Which bed?', type: 'text' }],
  };
  const UNSEEN: readonly (readonly [string, readonly AskFull[], Record<string, unknown>, string | null])[] = [
    ['a list cut short', [agenda(6)], {}, 'more'],
    [
      'four choices',
      [agenda(1)],
      { A1: roundOf({}, { options: ['a', 'b', 'c', 'd'].map(id => ({ id, label: id })) }) },
      null,
    ],
    [
      'a form',
      [agenda(1)],
      { A1: { ...roundOf(), action: formRound, agenda: { ...roundOf().agenda, rounds: [{ action: formRound }] } } },
      null,
    ],
    ['a to-do', [agenda(1)], { A1: roundOf({ page: { type: 'todo' }, action: { type: 'got-it' } }) }, null],
    ['an item that could not be read', [agenda(1)], { A1: undefined }, null],
    ['a Request on the item', [agenda(1)], { A1: roundOf({ requests: [{ id: 'A3', state: 'open' }] }) }, null],
    ['a right', [question(1, { raisedBy: 'daemon', raiser: 'git-accounts', raiseKey: 'merge-press:1' })], {}, null],
    ['two items', [agenda(1), agenda(2, { title: 'Which colour?' })], {}, null],
    ['twenty-five items', Array.from({ length: 25 }, (_, at) => agenda(at + 1)), {}, null],
  ];
  for (const [name, asks, rounds, next] of UNSEEN)
    it(`is an ordinary message where no question stands over the box: ${name}`, async () => {
      const { world, root, told, type } = await over({ draft: '' }, asks, rounds, next);
      await type('how far are you?');
      expect(strip(root)).toBeNull();
      expect(
        told.filter(each => each !== undefined),
        'the box is told of no item',
      ).toEqual([]);
      expect(root.querySelector('[data-agenda-line]'), 'the number stays').not.toBeNull();
      expect(world.sent).toEqual([]);
    });

  const HEAVY: readonly (readonly [string, AskFull, Record<string, unknown>])[] = [
    ['its title deletes', agenda(1, { title: 'Delete the backups?' }), roundOf()],
    ['an answer buys', agenda(1), roundOf({}, { options: [{ id: 'buy', label: 'Buy it' }] })],
  ];
  for (const [name, ask, round] of HEAVY)
    it(`goes with the item and presses nothing where ${name}: its buttons stay, and the ferret reads what was meant`, async () => {
      const { world, told, type, send } = await over({ draft: '' }, [ask], { A1: round });
      expect(told.at(-1)?.about).toHaveLength(1);
      await type('yes');
      await send();
      expect(world.sent).toEqual(withItem('yes'));
    });

  it('words begun while two waited press nothing when one of them is left: written for which one?', async () => {
    const { world, told, type, settle, send } = await over({ draft: '' }, [agenda(1), agenda(2)]);
    await type('red');
    clock.advance(1);
    world.list(agenda(2));
    await settle();
    expect(told.at(-1)?.about).toMatchObject([{ item: { id: 'A2' } }]);
    await send();
    expect(world.sent).toEqual(withItem('red'));
  });

  it('goes with an older kind of question, which takes a press, under the version he read', async () => {
    const ask = question(1);
    const { world, send } = await over({ draft: 'yes' }, [ask]);
    await send();
    expect(world.sent).toEqual(withItem('yes', `A1.v${ask.version}`));
  });

  it('is told once for a list that says the same again: the box is not drawn over and over', async () => {
    const { world, told, type, settle } = await over({ draft: '' }, [agenda(1)]);
    await type('Monday');
    const before = told.length;
    world.list(agenda(1));
    await settle();
    expect(told.length).toBe(before);
  });

  it('is no reply any more once a second item comes', async () => {
    const { world, told, settle } = await over({ draft: '' }, [agenda(1)]);
    expect(told.at(-1)).toBeDefined();
    world.list(agenda(1), agenda(2));
    await settle();
    expect(told.at(-1)).toBeUndefined();
  });

  it('is an ordinary message once the question is closed, also after a reload; it stands there again when the item asks something else', async () => {
    const { world, root, told } = await over({ draft: '' }, [agenda(4)]);
    await click(root, '[data-chat-answers-away]');
    expect(strip(root)).toBeNull();
    expect(told.at(-1)).toBeUndefined();
    expect(world.sent, 'nothing is answered').toEqual([]);
    expect(root.querySelector('[data-agenda-line]'), 'the number stays').not.toBeNull();
    // The page is loaded anew: what this device keeps is all that is known.
    await mounted?.unmount();
    expect(globalThis.localStorage.getItem(CLOSED_ITEMS_KEY), 'on the device').toContain('A4');
    told.length = 0;
    const again = await draw(world, { itemAtBox: item => void told.push(item) });
    expect(strip(again)).toBeNull();
    expect(told).toEqual([]);
    // News in its text is no new question.
    world.table.world.daemon.agendas.A4 = roundOf({
      id: 'A4',
      etag: 'etag-1b',
      agenda: { ...roundOf().agenda, whereWeAre: 'Half done.' },
    });
    world.list(agenda(4, { version: 5 }));
    await spin();
    expect(strip(again)).toBeNull();
    world.table.world.daemon.agendas.A4 = roundOf({ id: 'A4', etag: 'etag-2' }, { recommended: 'tonight' });
    world.list(agenda(4, { version: 6 }));
    await spin();
    expect(strip(again)).not.toBeNull();
    expect(told.at(-1)?.title).toBe('Tonight or Monday?');
  });
});
