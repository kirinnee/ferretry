/**
 * CHANGE ON THE BOARD'S PLAN AND SPEC QUESTION, on an item with no message box (its ferret is gone): the answer opens nothing with a Send of its own
 * (the owner, 2026-12-29: "agenda should never have a send"). Change needs words, so the page's one box asks for them and Change itself gives the
 * answer; Approve and Not now stay ONE press, and so does every other raiser's `change`. With a message box: `ask-page-composer.test.tsx`. Made-up content.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { flushKept, KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { agendaInPlace } from '../../../../app/lib/agenda-reply.ts';
import {
  alreadyAnswered,
  asksForWords,
  CHANGE_LABEL,
  changeOpenKey,
  changeWordsKey,
} from '../../../../app/lib/change-words.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
/** Closes the page as a reload does (the opened page is replaced by the next `open`). */
const leave = async (): Promise<void> => {
  await mounted?.unmount();
  mounted = null;
};
// What another suite pressed a moment ago did not lead to these pages.
beforeEach(() => answeredNotice.clear());
afterEach(async () => {
  await leave();
  globalThis.localStorage.clear();
});

const OPTIONS = [
  { id: 'approve', label: 'Approve', detail: 'The spec is right: start the work.' },
  { id: 'change', label: 'Change', detail: 'It needs changes.' },
  { id: 'not-now', label: 'Not now' },
];
const ACTION = { type: 'choice', options: OPTIONS, recommended: 'approve', why: 'Approve starts the work.' };
const round = (over: Record<string, unknown> = {}, reply?: Record<string, unknown>) => ({
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Approve the spec of Badge colour',
    topic: 'A7',
    premise: '&F1 has a spec (version 1) that needs your yes.',
    context: '',
    whereWeAre: '&F1 waits at spec version 1.',
    links: { tasks: ['F1'], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Approve starts the work.', ...(reply === undefined ? {} : { reply }) }],
  },
  action: ACTION,
  ...over,
});
const setup = (raiser = 'board', read: unknown = round()) => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser });
  world.daemon.agendas.A9 = read;
  return tableOf(world);
};
const answers = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer');
const open = async (table: ReturnType<typeof tableOf>) => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  return mounted.container;
};
const box = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>('.fy-ask-page__note');
const TAKES = ['approve', 'change', 'not-now'];
/** No button on the item is called Send. */
const noSend = (root: ParentNode): void =>
  expect([...root.querySelectorAll('button')].filter(each => /^send\b/iu.test(each.textContent ?? ''))).toEqual([]);
/** What an earlier version of the page kept under Change on this device. */
const keptBefore = (table: ReturnType<typeof tableOf>, text: string): void => {
  const daemon = table.runtime.connection.daemonId;
  const at = Date.now();
  globalThis.localStorage.setItem(
    KEPT_STORAGE_KEY,
    JSON.stringify({
      format: 1,
      kept: { [changeWordsKey(daemon, 'A9')]: { text, at }, [changeOpenKey(daemon, 'A9')]: { text: 'open', at } },
    }),
  );
};

describe('Change on the Board’s plan and spec question', () => {
  it('asks for the words first and has no Send: Change itself gives the answer, with them, once', async () => {
    const table = setup();
    const root = await open(table);
    expect(box(root)).toBeNull();
    await click(root, '[data-answer="change"]');
    expect(box(root)).not.toBeNull();
    expect(root.querySelector('[data-ask-hint]')?.textContent).toBe('Write it in the box below, then press Change.');
    noSend(root);
    // Pressed again with nothing written it still asks.
    await click(root, '[data-answer="change"]');
    expect(answers(table)).toHaveLength(0);
    await typeInto(box(root) as HTMLTextAreaElement, '  make the lid round  ');
    await click(root, '[data-answer="change"]');
    expect(answers(table).map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'change', text: 'make the lid round' } },
    ]);
  });

  it('the words of the box go with Approve and Not now too', async () => {
    for (const choice of ['approve', 'not-now']) {
      const table = setup('board', round({ wordsWith: TAKES }));
      const root = await open(table);
      await click(root, '[data-answer="change"]');
      await typeInto(box(root) as HTMLTextAreaElement, 'and the lid round');
      await click(root, `[data-answer="${choice}"]`);
      expect(answers(table).map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice, text: 'and the lid round' } },
      ]);
      await leave();
      globalThis.localStorage.clear();
    }
  });

  it('words an earlier version kept under Change stand in the one box, once, and its marks are gone', async () => {
    const table = setup();
    keptBefore(table, 'make the lid round');
    let root = await open(table);
    await spin();
    expect(box(root)?.value).toBe('make the lid round');
    flushKept();
    expect(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '').not.toMatch(/change-(words|open)/u);
    await leave();
    root = await open(table);
    expect(box(root)?.value).toBe('make the lid round');
    expect(answers(table)).toHaveLength(0);
  });

  it('opens the box on an item that shows the plan in a tab too, and sends the words with Change', async () => {
    const page = {
      v: 1,
      type: 'choice',
      need: 'Say whether this is what you want.',
      leftOut: [],
      tabs: [{ id: 'plan', title: 'Plan', body: '## Goal' }],
      ticks: { round: 1, done: {} },
    };
    const table = setup('board', round({ page }));
    const root = await open(table);
    expect(root.querySelector('[data-item-tab="plan"]')?.textContent).toBe('Plan');
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'Loop: yes, please.');
    await click(root, '[data-answer="change"]');
    expect(answers(table)).toHaveLength(1);
    expect(JSON.stringify(answers(table)[0])).toContain('Loop: yes, please.');
  });

  it('says nothing about the owner’s answer when the round could not be read after a refusal as closed', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'make the lid round');
    table.world.daemon.answer = { status: 409, code: 'closed', message: 'this round was answered (an_x: …)' };
    delete table.world.daemon.agendas.A9;
    await click(root, '[data-answer="change"]');
    await spin();
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('This question is already closed.');
  });

  it('stays when another device APPROVES while words wait under Change, and shows them; without words it leaves as before', async () => {
    for (const words of ['', 'make the lid round']) {
      const table = setup();
      let left = 0;
      mounted = await mountShell(
        <AskPage
          ask="A9"
          onBack={() => {
            left += 1;
          }}
          runtime={table.runtime}
        />,
      );
      const root = mounted.container;
      await click(root, '[data-answer="change"]');
      if (words !== '') await typeInto(box(root) as HTMLTextAreaElement, words);
      // Another device approved: the ask closes with the owner's yes, and the round is answered.
      table.world.daemon.asks.A9 = full(9, {
        type: 'agenda',
        from: undefined,
        about: { kind: 'machine' },
        raiser: 'board',
        state: 'dismissed',
        closeReason: 'approved',
        version: 2,
      } as never);
      table.world.daemon.agendas.A9 = round(
        { state: 'answered', etag: 'etag-2' },
        { at: '2026-12-24T18:00:00.000Z', by: 'device:other', answer: { effect: 'choose', choice: 'approve' } },
      );
      await interact(() => table.world.changed());
      await spin();
      if (words === '') expect(left).toBe(1);
      else {
        expect(left).toBe(0);
        expect(root.textContent).toContain(words);
        expect(root.querySelector('[data-ask-closed]')?.textContent).toContain('Approved');
      }
      await leave();
      globalThis.localStorage.clear();
    }
  });

  it('a line that breaks refuses nothing: the same answer stays on this device to go out again, and the words are kept', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'make the lid round');
    table.world.daemon.answer = { status: 502, code: 'bad_gateway', message: 'The line broke.' };
    await click(root, '[data-answer="change"]');
    await spin();
    expect(root.querySelector('[data-ask-refused]')).toBeNull();
    expect(table.runtime.answers.outbox.snapshot()).toHaveLength(1);
    expect(table.runtime.answers.onItsWay(table.runtime.connection.daemonId, 'A9')).toBe(true);
    flushKept();
    expect(localStorage.getItem('fy:agenda:kept') ?? '').toContain('make the lid round');
  });

  it('says a question closed without an answer (withdrawn, replaced) was closed before the answer arrived', async () => {
    const table = setup();
    const root = await open(table);
    table.world.daemon.answer = { status: 409, code: 'closed', message: 'this round was answered (an_x: …)' };
    table.world.daemon.agendas.A9 = round({ state: 'closed', etag: 'etag-2' });
    await click(root, '[data-answer="approve"]');
    await spin();
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe(
      'This question was closed before your answer arrived.',
    );
  });

  it('says that a request has ended when its time ran out, and only then', async () => {
    const expired = { at: '2026-12-24T18:00:00.000Z', default: 'park' };
    for (const [place, words] of [
      ['request', 'This request has ended: its time ran out. Nothing was done.'],
      ['inbox', 'This question was closed before your answer arrived.'],
    ] as const) {
      const table = setup();
      const root = await open(table);
      table.world.daemon.answer = { status: 409, code: 'closed', message: 'the words of the machine' };
      table.world.daemon.agendas.A9 = round({
        state: 'dismissed',
        etag: 'etag-2',
        request: { place, yes: [], expired } as never,
      });
      await click(root, '[data-answer="approve"]');
      await spin();
      expect(root.querySelector('[data-ask-refused]')?.textContent).toBe(words);
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('keeps Approve and Not now at ONE press, with no box', async () => {
    for (const choice of ['approve', 'not-now']) {
      const table = setup();
      const root = await open(table);
      await click(root, `[data-answer="${choice}"]`);
      expect(answers(table).map(each => each.body)).toEqual([{ etag: 'etag-1', reply: { type: 'choice', choice } }]);
      expect(box(root)).toBeNull();
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('keeps every other raiser’s `change` at one press (the rule is the Board’s question only)', async () => {
    const table = setup('mcp');
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    expect(answers(table).map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'change' } },
    ]);
    expect(box(root)).toBeNull();
    expect(asksForWords({ raiser: 'board' }, 'change')).toBe(true);
    expect(asksForWords({ raiser: 'board' }, 'approve')).toBe(false);
    expect(asksForWords({ raiser: 'loops' }, 'change')).toBe(false);
    expect(asksForWords({}, 'change')).toBe(false);
  });

  it('says another device’s answer in the option’s own words, never an id, when this one lost the race', async () => {
    const table = setup();
    const root = await open(table);
    table.world.daemon.answer = {
      status: 409,
      code: 'closed',
      message: 'this round was answered (an_4c4e1b: not-now by device:fy_device_id_91): it takes no other reply',
    };
    table.world.daemon.agendas.A9 = round(
      { state: 'answered', etag: 'etag-2' },
      { at: '2026-12-24T18:00:00.000Z', by: 'device:other', answer: { effect: 'choose', choice: 'not-now' } },
    );
    await click(root, '[data-answer="approve"]');
    await spin();
    const refused = root.querySelector('[data-ask-refused]')?.textContent ?? '';
    expect(refused).toBe('Already answered on another device: Not now.');
    expect(refused).not.toContain('an_');
    expect(refused).not.toContain('fy_device_id');
  });

  it('says only “Already answered.” when the answer has no label to say', () => {
    expect(alreadyAnswered(round() as never)).toBe('Already answered.');
    expect(
      alreadyAnswered(
        round(
          {},
          { at: '2026-12-24T18:00:00.000Z', by: 'device:other', answer: { effect: 'choose', choice: 'gone' } },
        ) as never,
      ),
    ).toBe('Already answered.');
  });

  it('shows the typed words as “not sent” when another device answered first, and Remove takes them away', async () => {
    const table = setup();
    // Kept under Change by an earlier version of the page, which this one never opened.
    keptBefore(table, 'make the lid round');
    // The item is answered on another device while this page is open.
    table.world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'answered',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
    });
    table.world.daemon.agendas.A9 = round(
      { state: 'answered', etag: 'etag-2' },
      { at: '2026-12-24T18:00:00.000Z', by: 'device:other', answer: { effect: 'choose', choice: 'approve' } },
    );
    await mounted?.unmount();
    mounted = null;
    const again = await open(table);
    const block = again.querySelector('[data-ask-unsent]');
    expect(block?.textContent).toContain('You had started an answer here. It was not sent:');
    expect(block?.textContent).toContain(CHANGE_LABEL);
    expect(block?.textContent).toContain('make the lid round');
    await click(again, '[data-ask-unsent-remove]');
    expect(again.querySelector('[data-ask-unsent]')).toBeNull();
  });
});

describe('a list row never answers a choice of the Board', () => {
  const row = (raiser: string) =>
    ({
      type: 'agenda',
      state: 'open',
      waiting: 'owner',
      raiser,
      raisedBy: raiser === 'board' ? 'person' : 'agent',
    }) as never;
  it('offers no one-tap answer to a plan or to how a topic runs, whatever is recommended', () => {
    // The plan's three options, and the two of "How should this topic run?".
    for (const recommended of ['approve', 'change', 'not-now', 'own', 'ask'])
      expect(agendaInPlace(row('board'), { type: 'choice', etag: 'e', recommended })).toBeUndefined();
  });
  it('keeps the one-tap answer of a Got it of the Board and of a choice of a ferret', () => {
    expect(agendaInPlace(row('board'), { type: 'got-it', etag: 'e' })).toEqual({ label: 'Got it' });
    expect(agendaInPlace(row('mcp'), { type: 'choice', etag: 'e', recommended: 'approve' })).toEqual({
      label: 'Use default',
    });
  });
});

describe('this file leaves the page API as it found it', () => {});
