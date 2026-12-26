/**
 * WHAT HE TYPED OR PICKED FOR A QUESTION THAT WAS THEN REWORDED, in a LONG form, on a page that closed, and in the earlier rounds: a pick is as
 * safe as a text, a body reworded twice loses neither text, the closed page shows what was left, and one Remove of an earlier round takes only
 * that round's entry. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { wordsOf } from '../../../../app/features/agenda/item/item-sections.tsx';
import { flushKept, KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { type FormField, keepForm } from '../../../../app/lib/form-values.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});

const FIELDS = (colour = 'The colour'): readonly FormField[] => [
  { id: 'colour', type: 'one', label: colour, options: [{ label: 'Red' }, { label: 'Blue' }] },
  { id: 'note', type: 'text', label: 'A note' },
];
const section = (id: string, title: string, body: string) => ({ id, title, body });
const SECTIONS = (colourBody = 'Pick a colour for the gate.', noteBody = 'Anything to add?') => [
  section('colour', 'The colour', colourBody),
  section('note', 'A note', noteBody),
];
const page = (sections: ReturnType<typeof SECTIONS>) => ({
  type: 'long-form',
  need: 'Answer what you like.',
  leftOut: [],
  tabs: [],
  sections,
  ticks: { round: 1, done: {} },
});
const longRound = (
  state: 'open' | 'answered',
  fields: readonly FormField[],
  sections: ReturnType<typeof SECTIONS>,
  rounds = 1,
) => ({
  id: 'A9',
  etag: state === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'The gate',
    topic: 'A7',
    premise: 'A few questions about the gate.',
    context: '',
    whereWeAre: 'Waiting for your thoughts.',
    links: { tasks: [], artifacts: [] },
    rounds: Array.from({ length: rounds }, () => ({ action: { type: 'form', fields } })),
  },
  action: { type: 'form', fields },
  page: page(sections),
});
const open = async (
  agenda: unknown,
  state: 'open' | 'answered' = 'open',
  ferrets: readonly { readonly id: string; readonly name: string }[] = [],
): Promise<HTMLElement> => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, {
    type: 'agenda',
    state,
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
  });
  world.daemon.agendas.A9 = agenda;
  const table = tableOf(world);
  table.ferrets.push(...ferrets);
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};
const stored = (): Record<string, { text: string }> =>
  (
    JSON.parse(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '{"format":1,"kept":{}}') as {
      kept: Record<string, { text: string }>;
    }
  ).kept;
const keep = (key: string, text: string): void => {
  const held = { format: 1, kept: { ...stored(), [key]: { text, at: Date.now() } } };
  globalThis.localStorage.setItem(KEPT_STORAGE_KEY, JSON.stringify(held));
};
/** The entry a long form wrote when he answered: the form's draft, the fingerprints and titles of the sections, the texts that left. */
const entryFor = (
  fields: readonly FormField[],
  draft: Record<string, string | readonly string[]>,
  sections: ReturnType<typeof SECTIONS>,
  wrote: Record<string, { title: string; text: string }> = {},
): string =>
  JSON.stringify({
    form: keepForm(fields, draft),
    sig: Object.fromEntries(sections.map(each => [each.id, wordsOf(each)])),
    titles: Object.fromEntries(sections.map(each => [each.id, each.title])),
    wrote,
  });
const daemonKey = async (): Promise<string> => {
  // The machine id of the test world: the page keeps its entry under it; find it from a first open.
  const world = askWorld();
  return tableOf(world).runtime.connection.daemonId;
};
const left = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-left-words]')].map(each => each.textContent ?? '');
const allStored = (): string => JSON.stringify(stored());

describe('a LONG form keeps what was typed or picked for a reworded question', () => {
  it('a PICK whose label was reworded: it stays under the old question, is not picked now, and is still on the device after the page wrote', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, entryFor(FIELDS(), { colour: 'Red' }, SECTIONS()));
    const root = await open(longRound('open', FIELDS('Which colour?'), SECTIONS()));
    // It stands under the question it was typed for, not at the end of the page.
    expect(root.querySelector('[data-section="colour"] [data-left-words]')?.textContent).toContain('Red');
    expect(root.querySelector('[data-section="note"] [data-left-words]')).toBeNull();
    expect(left(root).join(' ')).toContain('The colour');
    expect(left(root).join(' ')).toContain('Red');
    expect(
      root.querySelectorAll('[data-section="colour"] [aria-checked="true"], [data-section="colour"] input:checked'),
    ).toHaveLength(0);
    flushKept();
    expect(allStored()).toContain('Red');
    await mounted?.unmount();
    // A reload keeps it (the page wrote the entry with the words in it, not an empty one).
    const again = await open(longRound('open', FIELDS('Which colour?'), SECTIONS()));
    expect(left(again).join(' ')).toContain('Red');
  });

  it('a PICK under a reworded BODY (same title, same label): it goes to the left part, never erased', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, entryFor(FIELDS(), { colour: 'Red' }, SECTIONS()));
    const root = await open(longRound('open', FIELDS(), SECTIONS('Shall we keep the gate shut?')));
    expect(left(root).join(' ')).toContain('The colour');
    expect(left(root).join(' ')).toContain('Red');
    flushKept();
    expect(allStored()).toContain('Red');
    await mounted?.unmount();
    expect(left(await open(longRound('open', FIELDS(), SECTIONS('Shall we keep the gate shut?')))).join(' ')).toContain(
      'Red',
    );
  });

  it('a TEXT under a body reworded TWICE: both texts stay, neither overwrites the other', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, entryFor(FIELDS(), { note: 'first words' }, SECTIONS()));
    let root = await open(
      longRound('open', FIELDS(), SECTIONS('Pick a colour for the gate.', 'Anything about the latch?')),
    );
    expect(root.textContent).toContain('first words');
    flushKept();
    await mounted?.unmount();
    // He types again for the second wording, then the ferret rewords it once more.
    const now = JSON.parse(stored()[`${day}/A9/item/1`]?.text ?? '{}') as { form: string; sig: Record<string, string> };
    keep(
      `${day}/A9/item/1`,
      JSON.stringify({ ...now, form: JSON.stringify({ ...JSON.parse(now.form), draft: { note: 'second words' } }) }),
    );
    root = await open(
      longRound('open', FIELDS(), SECTIONS('Pick a colour for the gate.', 'Anything about the hinges?')),
    );
    expect(root.textContent).toContain('first words');
    expect(root.textContent).toContain('second words');
  });
});

describe('a LONG form, page OPEN: the words typed for a reworded question never stand bare under the new one', () => {
  const treeFields: readonly FormField[] = [{ id: 'tree', type: 'text', label: 'The tree' }];
  const tree = (title: string, body: string) => [section('tree', title, body)];

  it('the TITLE turned round: the old question is named over his words', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      entryFor(treeFields, { tree: 'yes, cut it down' }, tree('Cut the tree down?', 'The old tree.')),
    );
    const root = await open(longRound('open', treeFields, tree('Keep the tree?', 'The old tree.')));
    const wrote = root.querySelector('[data-section="tree"] [data-item-wrote]')?.textContent ?? '';
    expect(wrote).toContain('You wrote, for “Cut the tree down?”:');
    expect(wrote).toContain('yes, cut it down');
    expect(wrote).not.toContain('You wrote:yes');
  });

  it('only the BODY turned round (same title): it says typed for an earlier wording of that title', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      entryFor(treeFields, { tree: 'yes, cut it down' }, tree('The old tree', 'Shall I cut it down?')),
    );
    const root = await open(longRound('open', treeFields, tree('The old tree', 'Shall I keep it standing?')));
    const wrote = root.querySelector('[data-section="tree"] [data-item-wrote]')?.textContent ?? '';
    expect(wrote).toContain('Typed for an earlier wording of “The old tree”:');
    expect(wrote).toContain('yes, cut it down');
  });
});

describe('a page that closed shows what was left by a reworded question, and an earlier round is one block with one Remove', () => {
  it('a short form reworded while open, then answered elsewhere: the left words show under the old question; a question taken out says so', async () => {
    const day = await daemonKey();
    const fields: readonly FormField[] = [{ id: 'restart', type: 'yesno', label: 'Keep it running?' }];
    keep(
      `${day}/A9/form/1`,
      keepForm(fields, {}, [
        { id: 'restart', question: 'Restart at night?', answer: 'Yes' },
        { id: 'gone', question: 'Anything else?', answer: 'A word' },
      ]),
    );
    const round = {
      id: 'A9',
      etag: 'etag-2',
      state: 'answered',
      waiting: 'owner',
      topic: 'A7',
      agenda: {
        title: 'Night settings',
        topic: 'A7',
        premise: 'The night job needs your settings.',
        context: '',
        whereWeAre: 'Waiting.',
        links: { tasks: [], artifacts: [] },
        rounds: [
          {
            action: { type: 'form', fields },
            reply: {
              at: '2026-12-24T01:00:00.000Z',
              by: 'host',
              answer: { effect: 'answer', values: { restart: 'No' } },
            },
          },
        ],
      },
      action: { type: 'form', fields },
    };
    const root = await open(round, 'answered');
    const block = root.querySelector('[data-ask-unsent]')?.textContent ?? '';
    expect(block).toContain('Typed for an earlier wording of “Restart at night?”:');
    expect(block).toContain('Yes');
    expect(block).toContain('Typed for a question that is not asked any more: “Anything else?”:');
    expect(block).toContain('A word');
  });

  it('two earlier rounds, one of them a long form, with the round now a CHOICE: one block each, one Remove each, and Remove takes only its own round', async () => {
    const day = await daemonKey();
    const fields: readonly FormField[] = [
      { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
      { id: 'note', type: 'text', label: 'Anything else?' },
    ];
    keep(`${day}/A9/form/1`, keepForm(fields, { region: 'EU', note: 'a note for one' }));
    keep(
      `${day}/A9/item/2`,
      entryFor(FIELDS(), {}, SECTIONS(), { note: { title: 'A note', text: 'a long text that left' } }),
    );
    const round = {
      id: 'A9',
      etag: 'etag-3',
      state: 'open',
      waiting: 'owner',
      topic: 'A7',
      agenda: {
        title: 'The gate',
        topic: 'A7',
        premise: 'A few questions.',
        context: '',
        whereWeAre: 'Waiting.',
        links: { tasks: [], artifacts: [] },
        rounds: [
          { action: { type: 'form', fields } },
          { action: { type: 'form', fields: FIELDS() } },
          { action: { type: 'choice', options: [{ id: 'go', label: 'Go' }] } },
        ],
      },
      action: { type: 'choice', options: [{ id: 'go', label: 'Go' }] },
    };
    const root = await open(round);
    const blocks = [...root.querySelectorAll('[data-earlier-round]')];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.textContent).toContain('EU');
    expect(blocks[0]?.textContent).toContain('a note for one');
    expect(blocks[0]?.querySelectorAll('[data-left-remove]')).toHaveLength(1);
    expect(blocks[1]?.textContent).toContain('a long text that left');
    // Remove on the first round takes that round's entry, and not the other one.
    await click(blocks[0] as HTMLElement, '[data-left-remove]');
    await spin();
    flushKept();
    expect(root.querySelectorAll('[data-earlier-round]')).toHaveLength(1);
    expect(root.textContent).toContain('a long text that left');
    expect(allStored()).not.toContain('a note for one');
    expect(allStored()).toContain('a long text that left');
  });
});

describe('the third piece: an answered item speaks in the past, earlier rounds show on a closed page, the title line is not said twice', () => {
  it('a closed item with a page says what it NEEDED, and nothing of what follows; the open one says both, over its buttons', async () => {
    const withAfter = (state: 'open' | 'answered') => {
      const round = longRound(state, FIELDS(), SECTIONS());
      (round.agenda.rounds[0] as { after?: string }).after = 'The ferret starts on the gate.';
      return round;
    };
    const openRoot = await open(withAfter('open'));
    expect(openRoot.textContent).toContain('What I need from you');
    const then = openRoot.querySelector('[data-agenda-after]') as HTMLElement;
    expect(then.textContent).toBe('Then: The ferret starts on the gate.');
    const send = openRoot.querySelector('.fy-item__main') as HTMLElement;
    expect(then.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await mounted?.unmount();
    const closedRoot = await open(withAfter('answered'), 'answered');
    expect(closedRoot.textContent).toContain('What I needed from you');
    expect(closedRoot.textContent).not.toContain('What I need from you');
    expect(closedRoot.querySelector('[data-agenda-after]')).toBeNull();
  });

  it('the words typed for an EARLIER round show on a CLOSED page too, with one Remove for that round', async () => {
    const day = await daemonKey();
    const fields: readonly FormField[] = [
      { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
    ];
    keep(`${day}/A9/form/1`, keepForm(fields, { region: 'EU' }));
    const root = await open(longRound('answered', FIELDS(), SECTIONS(), 2), 'answered');
    const round = root.querySelector('[data-earlier-round]');
    expect(round?.textContent).toContain('EU');
    await click(round as HTMLElement, '[data-left-remove]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-earlier-round]')).toBeNull();
    expect(allStored()).not.toContain('Which region?');
  });

  it('a plugin card that stays its own when closed (MCP’s evening list) shows no earlier words, even if something sits under its keys', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/form/1`, keepForm(FIELDS(), { colour: 'Red' }));
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'answered',
      raiser: 'mcp',
      raiseKey: 'mcp.evening:2026-12-17',
    });
    world.daemon.agendas.A9 = longRound('answered', FIELDS(), SECTIONS(), 2);
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    expect(mounted.container.querySelector('[data-earlier-words]')).toBeNull();
  });

  it('left words under a section whose title is the old question say "earlier wording" once, not "old question" + the same title', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      JSON.stringify({
        form: keepForm(FIELDS(), {}, [{ id: 'colour', question: 'The colour', answer: 'Red' }]),
        sig: Object.fromEntries(SECTIONS().map(each => [each.id, wordsOf(each)])),
        titles: { colour: 'The colour', note: 'A note' },
        wrote: {},
      }),
    );
    const root = await open(longRound('open', FIELDS(), SECTIONS()));
    const block = root.querySelector('[data-section="colour"] [data-left-words]')?.textContent ?? '';
    expect(block).toContain('Typed for an earlier wording of “The colour”:');
    expect(block).toContain('Red');
    expect(block).not.toContain('You had typed for the old question');
  });
});

describe('Remove can be taken back until the page is closed (Undo lives in the page, nothing of it is stored)', () => {
  const treeFields: readonly FormField[] = [{ id: 'tree', type: 'text', label: 'The tree' }];

  it('words typed for an earlier round: Remove, then Undo writes them back; a reload after Remove makes it final', async () => {
    const day = await daemonKey();
    const fields: readonly FormField[] = [
      { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
    ];
    keep(`${day}/A9/form/1`, keepForm(fields, { region: 'EU' }));
    let root = await open(longRound('answered', FIELDS(), SECTIONS(), 2), 'answered');
    await click(root, '[data-earlier-round] [data-left-remove]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-earlier-round]')).toBeNull();
    expect(allStored()).not.toContain('Which region?');
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-earlier-round]')?.textContent).toContain('EU');
    expect(root.querySelector('[data-left-undo]')).toBeNull();
    expect(allStored()).toContain('Which region?');
    // Remove again, then close the page: the words are gone for good and there is nothing to undo.
    await click(root, '[data-earlier-round] [data-left-remove]');
    await spin();
    flushKept();
    await mounted?.unmount();
    root = await open(longRound('answered', FIELDS(), SECTIONS(), 2), 'answered');
    expect(root.querySelector('[data-earlier-round]')).toBeNull();
    expect(root.querySelector('[data-left-undo]')).toBeNull();
  });

  it('the block of a closed page (words not sent): Remove, then Undo brings it back', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, entryFor(FIELDS(), { note: 'my own words' }, SECTIONS()));
    const root = await open(longRound('answered', FIELDS(), SECTIONS()), 'answered');
    expect(root.querySelector('[data-ask-unsent]')?.textContent).toContain('my own words');
    await click(root, '[data-ask-unsent-remove]');
    await spin();
    expect(root.querySelector('[data-ask-unsent]')).toBeNull();
    expect(root.querySelector('[data-left-undo]')).not.toBeNull();
    await click(root, '[data-left-undo-button]');
    await spin();
    expect(root.querySelector('[data-ask-unsent]')?.textContent).toContain('my own words');
    expect(root.querySelector('[data-left-undo]')).toBeNull();
  });

  it('a long text that left its question (page open) has a Remove too, and Undo brings it back', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      entryFor(treeFields, { tree: 'yes, cut it down' }, [section('tree', 'Cut the tree down?', 'The old tree.')]),
    );
    const root = await open(longRound('open', treeFields, [section('tree', 'Keep the tree?', 'The old tree.')]));
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('yes, cut it down');
    await click(root, '[data-item-wrote-remove]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-item-wrote]')).toBeNull();
    expect(allStored()).not.toContain('yes, cut it down');
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('yes, cut it down');
    expect(allStored()).toContain('yes, cut it down');
  });

  it('words left under a reworded question: Remove then Undo (short form)', async () => {
    const day = await daemonKey();
    const fields: readonly FormField[] = [{ id: 'restart', type: 'yesno', label: 'Keep it running?' }];
    keep(`${day}/A9/form/1`, keepForm(fields, {}, [{ id: 'restart', question: 'Restart at night?', answer: 'Yes' }]));
    const round = longRound('open', fields, SECTIONS());
    delete (round as { page?: unknown }).page;
    const root = await open(round);
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Restart at night?');
    await click(root, '[data-left-words] [data-left-remove]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-left-words]')).toBeNull();
    expect(allStored()).not.toContain('Restart at night?');
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Restart at night?');
    expect(allStored()).toContain('Restart at night?');
  });
});

describe('who answered', () => {
  const answeredBy = (by: string | undefined) => {
    const round = longRound('answered', FIELDS(), SECTIONS());
    (round.agenda.rounds[0] as { reply?: unknown }).reply = {
      at: '2026-12-24T01:00:00.000Z',
      ...(by === undefined ? {} : { by }),
      answer: { effect: 'answer', values: { colour: 'Red' } },
    };
    return round;
  };
  const line = (root: ParentNode): string => root.querySelector('[data-item-given]')?.textContent ?? '';

  it('the owner (host or a paired device) "You answered"; anybody else "Answered for you" while no name is known; no by: the owner', async () => {
    for (const [by, expected] of [
      ['host', 'You answered: Red'],
      ['device:abc', 'You answered: Red'],
      [undefined, 'You answered: Red'],
      ['f-1', 'Answered for you: Red'],
    ] as const) {
      const root = await open(answeredBy(by), 'answered');
      expect(line(root)).toBe(expected);
      await mounted?.unmount();
    }
  });
});

describe('Undo puts back ONLY what was removed, into the form as it stands then', () => {
  const noteField: FormField = { id: 'note', type: 'text', label: 'Anything else?' };
  const restart: FormField = { id: 'restart', type: 'yesno', label: 'Keep it running?' };
  const shortRound = (state: 'open' | 'answered' = 'open') => {
    const round = longRound(state, [restart, noteField], SECTIONS());
    delete (round as { page?: unknown }).page;
    return round;
  };
  const withLeft = async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/form/1`,
      keepForm([restart, noteField], {}, [{ id: 'restart', question: 'Restart at night?', answer: 'Yes' }]),
    );
  };
  const box = (root: ParentNode): HTMLTextAreaElement =>
    root.querySelector('[data-form-field="note"] textarea') as HTMLTextAreaElement;

  it('short form: Remove, type in another field, Undo = the typed answer is still there and stored', async () => {
    await withLeft();
    const root = await open(shortRound());
    await click(root, '[data-left-words] [data-left-remove]');
    await typeInto(box(root), 'a long new answer');
    await spin();
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect(box(root).value).toBe('a long new answer');
    expect(allStored()).toContain('a long new answer');
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Restart at night?');
    expect(allStored()).toContain('Restart at night?');
  });

  it('short form: Remove, the answer is sent = no Undo line any more (it would write words back into a sent round)', async () => {
    await withLeft();
    const root = await open(shortRound());
    await click(root, '[data-left-words] [data-left-remove]');
    expect(root.querySelector('[data-left-undo]')).not.toBeNull();
    await typeInto(box(root), 'sent words');
    await click(root, '[data-form-send]');
    await spin();
    expect(root.querySelector('[data-left-undo]')).toBeNull();
  });

  it('long form: Remove, type in another section, Undo = the typed answer is still there and stored', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      JSON.stringify({
        form: keepForm(FIELDS(), {}, [{ id: 'colour', question: 'The old colour', answer: 'Red' }]),
        sig: Object.fromEntries(SECTIONS().map(each => [each.id, wordsOf(each)])),
        titles: { colour: 'The colour', note: 'A note' },
        wrote: {},
      }),
    );
    const root = await open(longRound('open', FIELDS(), SECTIONS()));
    await click(root, '[data-left-words] [data-left-remove]');
    await typeInto(root.querySelector('[data-section="note"] textarea') as HTMLTextAreaElement, 'my note');
    await spin();
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect((root.querySelector('[data-section="note"] textarea') as HTMLTextAreaElement).value).toBe('my note');
    expect(allStored()).toContain('my note');
    expect(allStored()).toContain('The old colour');
  });

  it('long form: the round is answered after Remove = no Undo line any more', async () => {
    const day = await daemonKey();
    keep(
      `${day}/A9/item/1`,
      JSON.stringify({
        form: keepForm(FIELDS(), {}, [{ id: 'colour', question: 'The old colour', answer: 'Red' }]),
        sig: Object.fromEntries(SECTIONS().map(each => [each.id, wordsOf(each)])),
        titles: { colour: 'The colour', note: 'A note' },
        wrote: {},
      }),
    );
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'open',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
    });
    world.daemon.agendas.A9 = longRound('open', FIELDS(), SECTIONS());
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    const root = mounted.container;
    await click(root, '[data-left-words] [data-left-remove]');
    expect(root.querySelector('[data-left-undo]')).not.toBeNull();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'answered',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
    });
    world.daemon.agendas.A9 = longRound('answered', FIELDS(), SECTIONS());
    await interact(() => world.changed());
    await spin(20);
    expect(root.querySelector('[data-left-undo]')).toBeNull();
  });

  it('removing a long text that left its question takes only THIS question’s left words with it; "Yes" of another question stays', async () => {
    const day = await daemonKey();
    const treeFields: readonly FormField[] = [{ id: 'tree', type: 'text', label: 'The tree' }];
    keep(
      `${day}/A9/item/1`,
      JSON.stringify({
        form: keepForm(treeFields, { tree: 'Yes' }, [{ id: 'old', question: 'Old question?', answer: 'Yes' }]),
        sig: { tree: wordsOf(section('tree', 'Cut the tree down?', 'The old tree.')) },
        titles: { tree: 'Cut the tree down?' },
        wrote: {},
      }),
    );
    const root = await open(longRound('open', treeFields, [section('tree', 'Keep the tree?', 'The old tree.')]));
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('Yes');
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Old question?');
    expect(root.querySelector('[data-item-questions-changed]')?.textContent).toContain('What you wrote is kept below');
    await click(root, '[data-item-wrote-remove]');
    expect(root.querySelector('[data-item-wrote]')).toBeNull();
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Old question?');
    // Nothing he wrote is kept below for that question any more, so the note no longer says it is.
    expect(root.querySelector('[data-item-questions-changed]')?.textContent ?? '').not.toContain(
      'What you wrote is kept below',
    );
  });
});

describe('Undo of a long text, and the same words with a trailing new line', () => {
  const treeFields: readonly FormField[] = [{ id: 'tree', type: 'text', label: 'The tree' }];
  const oldEntry = (text: string, left: readonly { id: string; question: string; answer: string }[] = []): string =>
    JSON.stringify({
      form: keepForm(treeFields, {}, left),
      sig: { tree: wordsOf(section('tree', 'Cut the tree down?', 'The old tree.')) },
      titles: { tree: 'Cut the tree down?' },
      wrote: { tree: { title: 'Cut the tree down?', text } },
    });

  it('a NEWER long text of the same question stands by the time of Undo: the old one goes to the left list, the newer one stays', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, oldEntry('older words'));
    const world = askWorld();
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      state: 'open',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
    });
    world.daemon.agendas.A9 = longRound('open', treeFields, [section('tree', 'Keep the tree?', 'The old tree.')]);
    const table = tableOf(world);
    mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
    await spin(20);
    const root = mounted.container;
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('older words');
    await click(root, '[data-item-wrote-remove]');
    await typeInto(root.querySelector('[data-section="tree"] textarea') as HTMLTextAreaElement, 'newer words');
    await spin();
    // The question is reworded once more while his page is open: what he typed since moves to the long texts that left.
    world.daemon.agendas.A9 = longRound('open', treeFields, [section('tree', 'Cut it later?', 'The old tree.')]);
    await interact(() => world.changed());
    await spin(20);
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('newer words');
    await click(root, '[data-left-undo-button]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-item-wrote]')?.textContent).toContain('newer words');
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('Cut the tree down?');
    expect(root.querySelector('[data-left-words]')?.textContent).toContain('older words');
    expect(allStored()).toContain('newer words');
    expect(allStored()).toContain('older words');
  });

  it('words that end in a new line are shown once, not as a long text AND as its trimmed copy', async () => {
    const day = await daemonKey();
    keep(`${day}/A9/item/1`, oldEntry('Yes\n', [{ id: 'tree', question: 'Cut the tree down?', answer: 'Yes' }]));
    const root = await open(longRound('open', treeFields, [section('tree', 'Keep the tree?', 'The old tree.')]));
    expect(root.querySelectorAll('[data-item-wrote]')).toHaveLength(1);
    expect(root.querySelector('[data-left-words]')).toBeNull();
  });
});
describe('who answered: a lead ferret with a known name', () => {
  it('"Answered by <name>" when the list names the ferret', async () => {
    const round = longRound('answered', FIELDS(), SECTIONS());
    (round.agenda.rounds[0] as { reply?: unknown }).reply = {
      at: '2026-12-24T01:00:00.000Z',
      by: 'f-1',
      answer: { effect: 'answer', values: { colour: 'Red' } },
    };
    const root = await open(round, 'answered', [{ id: 'f-1', name: 'fern' }]);
    expect(root.querySelector('[data-item-given]')?.textContent).toBe('Answered by Fern: Red');
  });
});
