/**
 * "WHAT SHOULD CHANGE?" ON THE BOARD'S PLAN AND SPEC QUESTION: Change opens a box in place (label, caret, Send, Cancel) and the words go
 * with the pick as `text`; Approve and Not now stay ONE press, and so does every other raiser's `change`. The words survive a reload, move in
 * from the message box, are never cut, and show as "not sent" when another device answered first, whose answer is said in the option's
 * own words. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { flushKept } from '../../../../app/hooks/use-kept.ts';
import { agendaInPlace } from '../../../../app/lib/agenda-reply.ts';
import {
  alreadyAnswered,
  asksForWords,
  CHANGE_LABEL,
  MAX_CHANGE_WORDS,
  overBy,
  WITHOUT_WORDS,
} from '../../../../app/lib/change-words.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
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
const box = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>('[data-ask-change] textarea');
const send = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-ask-change-send]');

describe('Change on the Board’s plan and spec question', () => {
  it('opens a box in place, with its label, the caret in it, Send and Cancel, and sends nothing yet', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    expect(root.querySelector('[data-ask-change] label')?.textContent).toBe(CHANGE_LABEL);
    expect(document.activeElement).toBe(box(root));
    expect(send(root)?.textContent).toBe('Send');
    expect(root.querySelector('[data-ask-change-cancel]')?.textContent).toBe('Cancel');
    expect(answers(table)).toHaveLength(0);
  });

  it('sends the words with the pick, as text, once', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, '  make the lid round  ');
    expect(root.querySelector('[data-ask-change-empty]')).toBeNull();
    await click(root, '[data-ask-change-send]');
    expect(answers(table).map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'change', text: 'make the lid round' } },
    ]);
  });

  it('may be sent empty: one quiet line says what follows, and the request has no text', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    expect(root.querySelector('[data-ask-change-empty]')?.textContent).toBe(WITHOUT_WORDS);
    await click(root, '[data-ask-change-send]');
    expect(answers(table).map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'change' } },
    ]);
  });

  it('Cancel closes the box, sends nothing and lets the words go', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'make the lid round');
    await click(root, '[data-ask-change-cancel]');
    expect(box(root)).toBeNull();
    expect(answers(table)).toHaveLength(0);
    await click(root, '[data-answer="change"]');
    expect(box(root)?.value).toBe('');
  });

  it('keeps Approve and Not now at ONE press, with no box', async () => {
    for (const choice of ['approve', 'not-now']) {
      const table = setup();
      const root = await open(table);
      await click(root, `[data-answer="${choice}"]`);
      expect(answers(table).map(each => each.body)).toEqual([{ etag: 'etag-1', reply: { type: 'choice', choice } }]);
      expect(root.querySelector('[data-ask-change]')).toBeNull();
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
    expect(root.querySelector('[data-ask-change]')).toBeNull();
    expect(asksForWords({ raiser: 'board' }, 'change')).toBe(true);
    expect(asksForWords({ raiser: 'board' }, 'approve')).toBe(false);
    expect(asksForWords({ raiser: 'loops' }, 'change')).toBe(false);
    expect(asksForWords({}, 'change')).toBe(false);
  });

  it('moves the words already typed in the page’s message box into the box, with no “not sent with this” question', async () => {
    const table = setup();
    const root = await open(table);
    const message = root.querySelector<HTMLTextAreaElement>('textarea');
    expect(message).not.toBeNull();
    await typeInto(message as HTMLTextAreaElement, 'the lid should be round');
    await click(root, '[data-answer="change"]');
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    expect(box(root)?.value).toBe('the lid should be round');
    expect(answers(table)).toHaveLength(0);
    await click(root, '[data-ask-change-send]');
    expect(answers(table).map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'change', text: 'the lid should be round' } },
    ]);
    // On success both boxes are empty.
    expect(root.querySelector('[data-ask-change]')).toBeNull();
    for (const field of root.querySelectorAll<HTMLTextAreaElement>('textarea')) expect(field.value).toBe('');
  });

  it('keeps the words across a reload, with the box open as it was', async () => {
    const table = setup();
    let root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'make the lid round');
    flushKept();
    await mounted?.unmount();
    mounted = null;
    root = await open(table);
    expect(box(root)?.value).toBe('make the lid round');
    expect(answers(table)).toHaveLength(0);
  });

  it('says by how much words are too long, sends nothing and cuts nothing', async () => {
    const table = setup();
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    const long = 'x'.repeat(MAX_CHANGE_WORDS + 7);
    await typeInto(box(root) as HTMLTextAreaElement, long);
    expect(overBy(long)).toBe(7);
    expect(root.querySelector('[data-ask-change-long]')?.textContent).toContain('7 characters too long');
    expect(send(root)?.disabled).toBe(true);
    await click(root, '[data-ask-change-send]');
    expect(answers(table)).toHaveLength(0);
    expect(box(root)?.value).toBe(long);
    // Exactly at the limit goes.
    await typeInto(box(root) as HTMLTextAreaElement, 'x'.repeat(MAX_CHANGE_WORDS));
    expect(send(root)?.disabled).toBe(false);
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
    expect(refused).not.toContain('device:');
  });

  it('says only “Already answered.” when the answer has no label to say', () => {
    expect(alreadyAnswered(round() as never)).toBe(
      'Already answered.',
    );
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
    const root = await open(table);
    await click(root, '[data-answer="change"]');
    await typeInto(box(root) as HTMLTextAreaElement, 'make the lid round');
    flushKept();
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

describe('a list row never sends Change without the box', () => {
  const row = (raiser: string) =>
    ({ type: 'agenda', state: 'open', waiting: 'owner', raiser, raisedBy: raiser === 'board' ? 'person' : 'agent' }) as never;
  it('offers no one-tap default when the Board’s recommended answer is Change; any other default stays', () => {
    const shown = { type: 'choice', etag: 'e', recommended: 'change' } as const;
    expect(agendaInPlace(row('board'), shown)).toBeUndefined();
    expect(agendaInPlace(row('mcp'), shown)).toEqual({ label: 'Use default' });
    expect(agendaInPlace(row('board'), { type: 'choice', etag: 'e', recommended: 'approve' })).toEqual({
      label: 'Use default',
    });
  });
});
