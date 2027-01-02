/**
 * THE RULES OF THE AGENDA'S OWN PAGE, one row each, the rule in plain words as its name. What the daemon may raise by itself has its rows in
 * `packages/cli/tests/integration/agenda-rules-real-daemon.test.ts`. The details of each rule stand beside its part; here it is only that it holds. Made-up content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { answeredNotice } from '../../../app/lib/answered-notice.ts';
import { spin, tableOf } from '../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../support/app/ask-world.ts';
import { FERRET, openWithBox } from '../../support/app/item-box.tsx';

ensureDom();

let clock: ManualClock;
let page: { readonly mounted: Mounted; readonly release: () => void } | undefined;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await page?.mounted.unmount();
  page?.release();
  page = undefined;
  clock.restore();
});

const YES_NO = {
  type: 'choice',
  options: [
    { id: 'yes', label: 'Yes' },
    { id: 'no', label: 'No' },
  ],
};
const itemWith = (action: object, over: object = {}) => ({
  id: 'A1',
  etag: 'A1.v1',
  state: 'open',
  waiting: 'owner',
  agenda: {
    title: 'The new bed',
    premise: 'The bed is empty.',
    context: '',
    whereWeAre: 'Nothing is sown.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action }],
  },
  action,
  ...over,
});
/** An item with a spec that waits for the yes, in a tab nobody has opened. */
const withSpec = (over: object = {}) =>
  itemWith(
    { type: 'got-it' },
    {
      page: {
        v: 1,
        type: 'got-it',
        overview: [{ label: 'You wanted', text: 'A new bed' }],
        leftOut: [],
        tabs: [{ id: 'spec', fromWork: 'spec', task: 'F1' }],
        ticks: { round: 1, done: {} },
      },
      hung: [
        {
          id: 'A10',
          kind: 'spec',
          thing: 'F1',
          version: 1,
          asked: 3,
          title: 'Approve the spec: The new bed',
          state: 'open',
          ...over,
        },
      ],
    },
  );

const open = async (read: unknown, over: Parameters<typeof full>[1] = {}) => {
  answeredNotice.clear();
  const table = tableOf(askWorld());
  const { daemon } = table.world;
  daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The new bed', ...over });
  daemon.agendas.A1 = read;
  daemon.agendas.A10 = { ...itemWith(YES_NO), id: 'A10', etag: 'A10.v3' };
  const opened = await openWithBox(table);
  page = opened;
  // A button that has just come takes no press for half a second.
  await interact(() => clock.advance(600));
  await spin();
  const button = (answer: string) => opened.root.querySelector<HTMLButtonElement>(`[data-answer="${answer}"]`);
  return {
    ...opened,
    button,
    press: async (answer: string) => {
      await interact(() => button(answer)?.click());
      await spin();
    },
    sent: () => opened.posts().map(each => (each.body as { readonly reply?: unknown } | undefined)?.reply),
  };
};

describe('the rules of the Agenda, on an item', () => {
  it('the words in the message box go with every press: in the answer, or right behind it as a message', async () => {
    const own = await open(itemWith(YES_NO));
    await own.type('Only the left side.');
    await own.press('yes');
    expect(own.sent()).toEqual([{ type: 'choice', choice: 'yes', text: 'Only the left side.' }]);
    await own.mounted.unmount();
    own.release();
    const right = await open(itemWith(YES_NO, { request: { yes: ['yes'] } }));
    await right.type('Only the left side.');
    await right.press('yes');
    expect(right.sent()).toEqual([{ type: 'choice', choice: 'yes' }]);
    expect(right.box.messages).toEqual(['Only the left side.']);
  });

  it('a yes needs a press and no typed word', async () => {
    const risky = await open(itemWith(YES_NO, { request: { yes: [], match: { yes: 'yes', text: 'garden-plan' } } }));
    expect(risky.root.querySelector('.fy-ask-sheet input')).toBeNull();
    expect(risky.button('yes')?.disabled).toBe(false);
    await risky.press('yes');
    expect(risky.sent()).toHaveLength(1);
  });

  it('a yes waits for no reading: nothing has to be opened or scrolled first', async () => {
    const spec = await open(withSpec());
    expect(spec.root.textContent).not.toMatch(/Read the spec|Read to the end|Open the spec first/u);
    expect(spec.button('act:yes')?.disabled).toBe(false);
  });

  it('words are never a yes: they go to the ferret with the item, which is with that ferret then, and the yes can still be pressed', async () => {
    for (const state of ['open', 'resting']) {
      const spec = await open(withSpec({ state }));
      expect(spec.button('act:yes')?.disabled, state).toBe(false);
      expect(spec.root.textContent).not.toMatch(/reads it first|Show the button/u);
      await spec.type('Is the bed in the sun?');
      await interact(spec.send);
      await spin();
      expect(spec.posts().map(each => each.body)).toEqual([{ more: 'Is the bed in the sun?', etag: 'A1.v1' }]);
      await spec.mounted.unmount();
      spec.release();
      // Opened again, as the machine says it now.
      const asks = { from: FERRET, type: 'agenda', title: 'The new bed' } as const;
      const again = await open(withSpec({ state }), {
        ...asks,
        waiting: 'ferret',
        reply: { ferret: FERRET, state: 'working', at: '2026-12-09T10:00:00.000Z' },
      });
      expect(again.root.querySelector('[data-ask-replied]')?.textContent).toMatch(/is working on it$/u);
      await again.press('act:yes');
      expect(again.sent(), state).toEqual([{ type: 'choice', choice: 'approve' }]);
      await again.mounted.unmount();
      again.release();
      page = undefined;
    }
  });

  it('words that went with his yes are no draft any more: they leave the box as the item is opened again', async () => {
    const WORDS = 'but keep: the grey footer';
    const answered = {
      state: 'ended',
      ended: { said: 'yes', words: `Approve: ${WORDS}`, at: '2026-12-09T10:00:00.000Z' },
    };
    const drafts = async (
      words: string,
      before: (box: { begunAt?: number; more: boolean }) => void = () => undefined,
    ) => {
      const spec = await open(withSpec(answered));
      before(spec.box);
      await spec.type(words);
      await spin();
      const { draft } = spec.box;
      await spec.mounted.unmount();
      spec.release();
      page = undefined;
      return draft;
    };
    expect(await drafts(WORDS)).toBe('');
    // Anything else is his: other words, a part of them, the same ones begun on this page, and words with a file.
    expect(await drafts('And the hours too.')).toBe('And the hours too.');
    expect(await drafts('the grey footer')).toBe('the grey footer');
    expect(await drafts(WORDS, box => Object.assign(box, { begunAt: 5 }))).toBe(WORDS);
    expect(await drafts(WORDS, box => Object.assign(box, { more: true }))).toBe(WORDS);
  });
});
