/**
 * ONE SEND TAKES THE FIELDS, THE WORDS AND THE FILES (Kirin, 2026-12-26: "we can always answer the form AND type in the composer. when sending, it
 * should include the forms answer + the composer answer"), the form has no Send of its own ("the send button of the composer covers it"), and what
 * was typed for an earlier round stands in the form again or in the message box ("why do we need to quote that?"). Made-up content.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import { flushKept, KEPT_STORAGE_KEY, putKept } from '../../../../app/hooks/use-kept.ts';
import { type FormField, keepForm } from '../../../../app/lib/form-values.ts';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { oneQuestion } from '../../../../app/lib/one-question.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { TOO_OLD } from '../../../../app/lib/ask-answers.ts';
import { click, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { FERRET, openWithBox } from '../../../support/app/item-box.tsx';

ensureDom();

// The page forgets the kept words a moment after the box holds them: a clock the test moves, so no real wait is spent.
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});

let page: { readonly mounted: Mounted; readonly release: () => void } | undefined;
const close = async (): Promise<void> => {
  await page?.mounted.unmount();
  page?.release();
  page = undefined;
};
afterEach(async () => {
  await close();
  flushKept();
  globalThis.localStorage.clear();
  clock.restore();
});

const FIELDS: readonly FormField[] = [
  { id: 'region', type: 'one', label: 'Which bed?', options: [{ label: 'North' }, { label: 'South' }] },
  { id: 'note', type: 'text', label: 'Anything else?' },
  { id: 'seed', type: 'text', label: 'Which seeds?' },
];
const formRound = (over: { fields?: readonly FormField[]; rounds?: readonly unknown[]; etag?: string } = {}) => {
  const action = { type: 'form', fields: over.fields ?? FIELDS };
  return {
    id: 'A1',
    etag: over.etag ?? 'etag-1',
    state: 'open',
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      title: 'The new bed',
      topic: 'A7',
      premise: 'The bed is empty.',
      context: '',
      whereWeAre: 'Nothing is sown.',
      links: { tasks: [], artifacts: [] },
      rounds: [...(over.rounds ?? []), { action }],
    },
    action,
  };
};
const choiceRound = (rounds: readonly unknown[] = []) => {
  const action = {
    type: 'choice',
    options: [
      { id: 'merge', label: 'Yes, merge it' },
      { id: 'no', label: 'No' },
    ],
  };
  const read = formRound({ rounds });
  return { ...read, action, agenda: { ...read.agenda, rounds: [...rounds, { action }] } };
};
/** Four answers of a ferret's own: one question to pick from. */
const fourRound = (over: Record<string, unknown> = {}) => {
  const action = {
    type: 'choice',
    options: [
      { id: 'moss', label: 'Moss', detail: 'it needs shade.' },
      { id: 'plum', label: 'Plum' },
      { id: 'reed', label: 'Reed' },
      { id: 'sand', label: 'Sand' },
    ],
    recommended: 'moss',
    why: 'the wall is dark.',
  };
  const read = formRound();
  return { ...read, action, agenda: { ...read.agenda, rounds: [{ action, after: 'I paint it.' }] }, ...over };
};
const EARLIER = { action: { type: 'form', fields: FIELDS } };

const open = async (read: unknown, table = tableOf(askWorld())) => {
  await close();
  // No press led here a moment ago: the box would take no Send for half a second.
  answeredNotice.clear();
  table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', title: 'The new bed' });
  table.world.daemon.agendas.A1 = read;
  const opened = await openWithBox(table);
  page = opened;
  return opened;
};
const field = (root: ParentNode, id: string) =>
  root.querySelector<HTMLTextAreaElement>(`[data-form-field="${id}"] textarea`) as HTMLTextAreaElement;
const pick = async (root: ParentNode, text: string): Promise<void> => {
  const row = [...root.querySelectorAll('label')].find(each => each.textContent?.includes(text));
  await interact(() => row?.querySelector('input')?.click());
  await spin();
};
const stored = (): string => globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '';
/** What this device kept for an earlier visit. */
const keep = (table: ReturnType<typeof tableOf>, place: string, text: string): void => {
  const held = JSON.parse(stored() || '{"format":1,"kept":{}}') as { kept: Record<string, unknown> };
  held.kept[`${table.runtime.connection.daemonId}/A1/${place}`] = { text, at: Date.now() };
  globalThis.localStorage.setItem(KEPT_STORAGE_KEY, JSON.stringify(held));
};
const held = () => clock.advance(1_600);

describe('one send takes everything', () => {
  it('no Send in the form; the arrow sleeps with nothing in it, wakes with one field, and sends fields, words and file at once', async () => {
    const { root, box, posts, type, send } = await open(formRound());
    expect(root.querySelector('[data-form-send]')).toBeNull();
    expect(root.querySelector('[data-form-count]')?.textContent).toBe('0 of 3 answered');
    expect(box.props.fields).toBe('empty');
    expect(send).toThrow('Write your answer first.');
    await pick(root, 'North');
    expect(box.props.fields).toBe('filled');
    await type('But not before May.');
    box.more = true;
    box.extras = { words: 'File: %attachment:0123456789/bed.png' };
    await interact(send);
    await spin();
    expect(posts().map(each => each.body)).toEqual([
      {
        etag: 'etag-1',
        reply: {
          type: 'form',
          values: { region: 'North' },
          text: 'But not before May.\n\nFile: %attachment:0123456789/bed.png',
        },
      },
    ]);
    expect([box.draft, box.more]).toEqual(['', false]);
    expect(stored()).not.toContain('North');
  });

  it('the fields alone, with an empty box; and the words alone are words, never a form', async () => {
    const one = await open(formRound());
    await typeInto(field(one.root, 'note'), 'Only herbs');
    await spin();
    await interact(one.send);
    await spin();
    expect(one.posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'form', values: { note: 'Only herbs' } } },
    ]);
    const two = await open(formRound());
    await two.type('Ask my neighbour.');
    await interact(two.send);
    await spin();
    expect(two.posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'words', text: 'Ask my neighbour.' } },
    ]);
  });

  it('a computer that does not know words beside a form refuses: fields AND words stand there again, and it says why', async () => {
    const table = tableOf(askWorld());
    const first = await open(formRound(), table);
    await pick(first.root, 'South');
    await first.type('Mind the frost.');
    table.world.daemon.answer = {
      status: 400,
      code: 'invalid_request',
      message: 'the request body is invalid',
    } as never;
    await interact(first.send);
    await spin(20);
    expect(first.root.querySelector('[data-ask-refused]')?.textContent).toBe(TOO_OLD);
    expect(first.root.querySelector('[data-form-count]')?.textContent).toContain('1 of 3 answered');
    expect(first.box.draft).toContain('Mind the frost.');
    // And the fields on the item opened again (the words are in the box by now, which keeps its own draft).
    const again = await open(formRound(), table);
    await spin(20);
    expect(again.root.querySelector('[data-form-count]')?.textContent).toContain('1 of 3 answered');
  });

  it('where no message box can take the answer the form keeps its own Send', async () => {
    const table = tableOf(askWorld());
    table.world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda' });
    table.world.daemon.agendas.A1 = formRound();
    // What the message box of a stopped or a finished ferret says (`session-chat-page.tsx` of Conversation: `onUsable(false)`).
    const opened = await openWithBox(table, false);
    page = opened;
    const send = opened.root.querySelector<HTMLButtonElement>('[data-form-send]');
    expect(send?.disabled).toBe(true);
    await pick(opened.root, 'South');
    expect(send?.disabled).toBe(false);
    await click(opened.root, '[data-form-send]');
    expect(opened.posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'form', values: { region: 'South' } } },
    ]);
  });
});

describe('one question with options is answered by the press', () => {
  it('four options as well: the press sends the one pressed, with the words and the file, and the box is empty', async () => {
    const { root, box, posts, type } = await open(fourRound());
    expect(root.querySelectorAll('[data-answer]')).toHaveLength(4);
    expect(root.querySelectorAll('[data-agenda-form], [data-form-send]')).toHaveLength(0);
    for (const said of ['Moss', 'it needs shade.', 'Plum', 'Reed', 'Sand', 'the wall is dark.'])
      expect(root.textContent).toContain(said);
    expect(box.props.fields).toBeUndefined();
    await type('But only the gate.');
    box.more = true;
    box.extras = { words: '%attachment:a1' };
    await click(root, '[data-answer="reed"]');
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'reed', text: 'But only the gate.\n\n%attachment:a1' } },
    ]);
    expect(box.draft).toBe('');
    expect(box.more).toBe(false);
  });

  it('words alone are words', async () => {
    const one = await open(fourRound());
    await one.type('None of them.');
    await interact(one.send);
    await spin();
    expect(one.posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'words', text: 'None of them.' } },
    ]);
  });

  it('a form with that one question too: its label stands over the options, and nothing is marked first', async () => {
    const only = formRound({ fields: FIELDS.slice(0, 1) });
    const { root, box, posts, type } = await open(only);
    expect(root.querySelector('[data-one-question]')?.textContent).toBe('Which bed?');
    expect(root.querySelectorAll('[data-agenda-form], [data-form-send], input')).toHaveLength(0);
    expect(box.props.fields).toBeUndefined();
    expect(root.querySelector('[data-ask-words-go]')).toBeNull();
    await type('The left half.');
    expect(root.querySelector('[data-ask-words-go]')?.textContent).toBe('Your words go with your answer.');
    await click(root, '[data-answer="pick-1"]');
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'form', values: { region: 'South' }, text: 'The left half.' } },
    ]);
  });

  it('is only a question to pick ONE from: a text, a pick of several and two questions stay a form', () => {
    const of = (fields: readonly FormField[]) => oneQuestion(formRound({ fields }) as unknown as AgendaRound);
    const sent: unknown[] = [];
    const yes = of([{ id: 'go', type: 'yesno', label: 'Go on?', recommended: ['Yes'] }]);
    const choices = yes?.choices(reply => sent.push(reply)) ?? [];
    expect(choices.map(each => [each.label, each.recommended])).toEqual([
      ['Yes', true],
      ['No', false],
    ]);
    choices[1]?.onPress();
    expect(sent).toEqual([{ type: 'form', values: { go: 'No' } }]);
    expect(of(FIELDS)).toBeUndefined();
    expect(of(FIELDS.slice(1, 2))).toBeUndefined();
    expect(of([{ id: 'x', type: 'many', label: 'Which?', options: [{ label: 'A' }] }])).toBeUndefined();
    expect(oneQuestion(fourRound() as unknown as AgendaRound)).toBeUndefined();
    expect(oneQuestion(undefined)).toBeUndefined();
  });

  it('several answers wait for the message box, whose grey line counts them', async () => {
    const { root, box, type } = await open(formRound());
    expect(box.props.says).toBeUndefined();
    await pick(root, 'South');
    expect(box.props.says).toBe('Sends your answer');
    await typeInto(field(root, 'note'), 'Yes.');
    await typeInto(field(root, 'seed'), 'Oats.');
    expect(box.props.says).toBe('Sends your 3 answers');
    // No press answers here, so nothing is said of one.
    await type('Before May.');
    expect(root.querySelector('[data-ask-words-go]')).toBeNull();
  });
});

describe('what was typed for an earlier round comes back', () => {
  it('the same questions in a new round: what he typed stands in them, "from before", and the ferret is told he did not touch it', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { region: 'North', note: 'Only herbs', seed: 'Basil' }));
    const { root, box, posts, send } = await open(formRound({ rounds: [EARLIER] }), table);
    expect(field(root, 'note').value).toBe('Only herbs');
    expect(root.querySelectorAll('[data-from-before]')).toHaveLength(3);
    expect(root.textContent).not.toContain('You had typed for');
    expect(box.props.fields).toBe('before');
    expect(box.draft).toBe('');
    await typeInto(field(root, 'seed'), 'Basil and dill');
    await spin();
    expect(root.querySelectorAll('[data-from-before]')).toHaveLength(2);
    expect(box.props.fields).toBe('filled');
    await interact(send);
    await spin();
    expect(posts().map(each => each.body)).toEqual([
      {
        etag: 'etag-1',
        reply: {
          type: 'form',
          values: { region: 'North', note: 'Only herbs', seed: 'Basil and dill' },
          fromBefore: ['region', 'note'],
        },
      },
    ]);
  });

  it('a question that is gone: its words go into the box after what stands there, once, and the device forgets them only then', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { region: 'North', seed: 'Basil' }));
    const read = formRound({ fields: FIELDS.slice(1, 2), rounds: [EARLIER] });
    const first = await open(read, table);
    expect(first.box.draft).toBe('Which seeds?\nBasil');
    expect(first.box.options).toMatchObject({
      focus: false,
      note: 'From an earlier question, not sent yet.',
      takeOut: 'Take it out',
    });
    expect(first.box.draft, 'a pick without its question means nothing').not.toContain('North');
    expect(stored(), 'still on the device: a reload now loses nothing').toContain('Basil');
    // A reload in between: the box had saved them, so they are not put in twice.
    const draft = first.box.draft;
    const again = await open(read, table);
    await again.type(`Hello\n\n${draft}`);
    await spin();
    expect(again.box.draft.split('Basil')).toHaveLength(2);
    await interact(held);
    expect(stored()).not.toContain('Basil');
  });

  it('after a reload the line and its way out stand over the words again, until he changes them', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { seed: 'Basil' }));
    const read = formRound({ fields: FIELDS.slice(1, 2), rounds: [EARLIER] });
    const first = await open(read, table);
    const draft = first.box.draft;
    await interact(held);
    // Reloaded: the box reads its own draft a moment later.
    const again = await open(read, table);
    expect(again.box.options).toBeUndefined();
    await again.type(draft);
    await spin();
    expect(again.box.options).toEqual({
      focus: false,
      note: 'From an earlier question, not sent yet.',
      takeOut: 'Take it out',
      before: '',
    });
    expect(again.box.draft).toBe(draft);
    // Changed: they are his words of now, and the next reload says nothing over them.
    await again.type(`${draft} and dill`);
    await spin();
    expect(stored()).not.toContain('Basil');
    const last = await open(read, table);
    await last.type(draft);
    await spin();
    expect(last.box.options).toBeUndefined();
  });

  it('taken out of the box: they do not come back', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { seed: 'Basil' }));
    const { box, type } = await open(formRound({ fields: FIELDS.slice(1, 2), rounds: [EARLIER] }), table);
    expect(box.draft).toContain('Basil');
    await type('');
    await spin();
    expect(box.draft).toBe('');
    await interact(held);
    expect(stored()).not.toContain('Basil');
  });

  it('beside a choice nothing goes into the box, so a yes to a merge stays a bare yes; the words wait for the next round that is none', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { seed: 'Basil' }));
    const { root, box, posts } = await open(choiceRound([EARLIER]), table);
    expect(box.draft).toBe('');
    await click(root, '[data-answer="merge"]');
    expect(posts().map(each => each.body)).toEqual([{ etag: 'etag-1', reply: { type: 'choice', choice: 'merge' } }]);
    // The press took nothing of them along: with the answer in, they are still on this device, where they were typed.
    await interact(held);
    flushKept();
    const place = `${table.runtime.connection.daemonId}/A1/form/1`;
    expect((JSON.parse(stored()) as { kept: Record<string, { text: string }> }).kept[place]?.text).toContain('Basil');
    const next = await open(
      formRound({ fields: FIELDS.slice(1, 2), rounds: [EARLIER, { action: choiceRound().action }], etag: 'etag-3' }),
      table,
    );
    expect(next.box.draft).toBe('Which seeds?\nBasil');
  });

  it('sent while the words still wait for the box (he is typing there): they are not in the answer, and not forgotten with it', async () => {
    const table = tableOf(askWorld());
    const read = formRound({ fields: FIELDS.slice(1, 2), rounds: [EARLIER] });
    // The box is in use when the page opens, so nothing is put into it.
    keep(table, 'form/2', keepForm(FIELDS.slice(1, 2), {}, []));
    const { root, box, send, posts, type } = await open(read, table);
    const field2 = field(root, 'note');
    await typeInto(field2, 'Only herbs');
    await type('Hello');
    putKept(
      table.runtime.store,
      `${table.runtime.connection.daemonId}/A1/form/2`,
      keepForm(FIELDS.slice(1, 2), { note: 'Only herbs' }, [{ id: 'seed', question: 'Which seeds?', answer: 'Basil' }]),
    );
    expect(box.draft).toBe('Hello');
    await interact(send);
    await spin();
    await interact(held);
    expect(posts().map(each => (each.body as { reply: unknown }).reply)).toEqual([
      { type: 'form', values: { note: 'Only herbs' }, text: 'Hello' },
    ]);
    flushKept();
    expect(stored()).toContain('Basil');
    expect(stored()).not.toContain('Only herbs');
  });

  it('what the computer took in an earlier round is never filled in again', async () => {
    const table = tableOf(askWorld());
    keep(table, 'form/1', keepForm(FIELDS, { note: 'Only herbs', seed: 'Basil' }));
    const answered = {
      ...EARLIER,
      reply: { at: '2026-12-26T01:00:00.000Z', by: 'owner', answer: { values: { note: 'Only herbs' } } },
    };
    const { root, box } = await open(formRound({ rounds: [answered] }), table);
    expect(field(root, 'note').value).toBe('');
    expect(field(root, 'seed').value).toBe('Basil');
    expect(box.draft).toBe('');
  });
});
