/**
 * "YOU HAD STARTED AN ANSWER HERE. IT WAS NOT SENT:" on a page that turned answered or closed (another device answered it): the words typed on THIS
 * device for a short form, a long form and the page's own message box, each question with its words, one Copy, a Remove that takes them away
 * for good. Nothing for an input item, nothing when this page sent them, nothing when nothing was typed. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { wordsOf } from '../../../../app/features/agenda/item/item-sections.tsx';
import { UnsentWords } from '../../../../app/features/agenda/unsent-words.tsx';
import { flushKept, KEPT_STORAGE_KEY } from '../../../../app/hooks/use-kept.ts';
import { type FormField, keepForm } from '../../../../app/lib/form-values.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});

const FIELDS: readonly FormField[] = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'note', type: 'text', label: 'Anything else?' },
];
const SECTIONS = [
  { id: 'colour', title: 'The colour', body: 'Pick a colour for the gate.' },
  { id: 'note', title: 'A note', body: 'Anything to add?' },
];
const LONG_FIELDS: readonly FormField[] = [
  { id: 'colour', type: 'one', label: 'The colour', options: [{ label: 'Red' }, { label: 'Blue' }] },
  { id: 'note', type: 'text', label: 'A note' },
];
const roundOf = (
  state: 'open' | 'answered',
  values?: Record<string, string>,
  page?: Record<string, unknown>,
  now?: readonly FormField[],
) => {
  const fields = now ?? (page === undefined ? FIELDS : LONG_FIELDS);
  return {
    id: 'A9',
    etag: state === 'open' ? 'etag-1' : 'etag-2',
    state,
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      title: 'Night settings',
      topic: 'A7',
      premise: 'The night job needs your settings.',
      context: '',
      whereWeAre: 'Waiting for the form.',
      links: { tasks: [], artifacts: [] },
      rounds: [
        {
          action: { type: 'form', fields },
          ...(values === undefined
            ? {}
            : { reply: { at: '2026-12-24T01:00:00.000Z', by: 'owner', answer: { effect: 'answer', values } } }),
        },
      ],
    },
    action: { type: 'form', fields },
    ...(page === undefined ? {} : { page }),
  };
};
const longPage = () => ({
  type: 'long-form',
  need: 'Answer what you like.',
  leftOut: [],
  tabs: [],
  sections: SECTIONS,
  ticks: { round: 1, done: {} },
});
const setup = (read: unknown, type: 'agenda' | 'input' = 'agenda', state: 'open' | 'answered' = 'open') => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type, state, from: undefined, about: { kind: 'machine' }, raiser: 'board' });
  world.daemon.agendas.A9 = read;
  return tableOf(world);
};
const closeElsewhere = (
  table: ReturnType<typeof tableOf>,
  values?: Record<string, string>,
  page?: Record<string, unknown>,
) => {
  table.world.daemon.asks.A9 = full(9, {
    type: 'agenda',
    state: 'answered',
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
    version: 2,
  });
  table.world.daemon.agendas.A9 = roundOf('answered', values, page);
};
const load = async (table: ReturnType<typeof tableOf>): Promise<HTMLElement> => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};
const keep = (key: string, text: string): void => {
  const held = JSON.parse(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '{"format":1,"kept":{}}') as {
    kept: Record<string, unknown>;
  };
  held.kept[key] = { text, at: Date.now() };
  globalThis.localStorage.setItem(KEPT_STORAGE_KEY, JSON.stringify({ format: 1, kept: held.kept }));
};
const unsent = (root: ParentNode): string => root.querySelector('[data-ask-unsent]')?.textContent ?? '';
const LINE = 'You had started an answer here. It was not sent:';

describe('words typed here that were not sent, on a page answered elsewhere', () => {
  it('a half-filled short form: answered on the other device while this page is open, then after a reload; Remove takes it away for good', async () => {
    const table = setup(roundOf('open'));
    const daemon = table.runtime.connection.daemonId;
    let root = await load(table);
    const row = [
      ...(root.querySelector('[data-form-field="region"]') as HTMLElement).querySelectorAll<HTMLElement>(
        'label, button',
      ),
    ].find(each => each.textContent?.includes('EU'));
    await interact(() => (row?.querySelector<HTMLInputElement>('input') ?? row)?.click());
    await typeInto(
      (root.querySelector('[data-form-field="note"]') as HTMLElement).querySelector('textarea') as HTMLTextAreaElement,
      'Please not at night',
    );
    flushKept();
    closeElsewhere(table, { region: 'US' });
    table.world.changed();
    await spin(30);
    expect(unsent(root)).toContain(LINE);
    expect(unsent(root)).toContain('Which region?');
    expect(unsent(root)).toContain('EU');
    expect(unsent(root)).toContain('Anything else?');
    expect(unsent(root)).toContain('Please not at night');
    // A reload of this device finds the same words.
    await mounted?.unmount();
    root = await load(tableOf(table.world));
    expect(unsent(root)).toContain('Please not at night');
    // Remove: gone now, and after a reload.
    await click(root, '[data-ask-unsent-remove]');
    await spin(10);
    expect(unsent(root)).toBe('');
    await mounted?.unmount();
    root = await load(tableOf(table.world));
    expect(unsent(root)).toBe('');
    expect(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '').not.toContain(`${daemon}/A9/form/1`);
  });

  it('a long form: the question by its title with the words, and the long text that left its question', async () => {
    const table = setup(roundOf('answered', { colour: 'Blue' }, longPage()), 'agenda', 'answered');
    const daemon = table.runtime.connection.daemonId;
    keep(
      `${daemon}/A9/item/1`,
      JSON.stringify({
        form: keepForm(LONG_FIELDS, { colour: 'Red', note: 'A long thought about the gate' }),
        sig: {},
        titles: {},
        wrote: { old: { title: 'An old question', text: 'Words from a question that was taken out' } },
      }),
    );
    const root = await load(table);
    expect(unsent(root)).toContain(LINE);
    expect(unsent(root)).toContain('The colour');
    expect(unsent(root)).toContain('Red');
    expect(unsent(root)).toContain('A note');
    expect(unsent(root)).toContain('A long thought about the gate');
    expect(unsent(root)).toContain('Words from a question that was taken out');
    // Words that left their question (it was reworded or went while his page was open) are said to be for an earlier wording, never bare.
    expect(unsent(root)).toContain('Typed for an earlier wording of “An old question”:');
  });

  it('the page’s own message box keeps its words itself: they are not repeated in the block', async () => {
    const table = setup(roundOf('answered', { region: 'US' }), 'agenda', 'answered');
    const daemon = table.runtime.connection.daemonId;
    keep(`${daemon}/A9/words`, 'Tell the ferret to wait');
    const root = await load(table);
    expect(unsent(root)).toBe('');
    expect((root.querySelector('textarea') as HTMLTextAreaElement | null)?.value ?? root.textContent).toContain(
      'Tell the ferret to wait',
    );
  });

  it('nothing is shown when nothing was typed, or when the machine took exactly these words', async () => {
    const table = setup(roundOf('answered', { region: 'EU' }), 'agenda', 'answered');
    const daemon = table.runtime.connection.daemonId;
    let root = await load(table);
    expect(unsent(root)).toBe('');
    keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { region: 'EU' }));
    await mounted?.unmount();
    root = await load(tableOf(table.world));
    expect(unsent(root), 'the same pick as the answer is not "not sent"').toBe('');
  });

  describe('words stay under the question they were typed for (the ferret reworded it while he was away)', () => {
    const DELETE: readonly FormField[] = [{ id: 'gone', type: 'yesno', label: 'Delete it?' }];
    const KEEP: readonly FormField[] = [{ id: 'gone', type: 'yesno', label: 'Keep it?' }];

    it('short form, the same id reworded: the OLD question over his Yes, and the machine taking Yes for the new one does not hide it', async () => {
      const table = setup(roundOf('answered', { gone: 'Yes' }, undefined, KEEP), 'agenda', 'answered');
      const daemon = table.runtime.connection.daemonId;
      keep(`${daemon}/A9/form/1`, keepForm(DELETE, { gone: 'Yes' }));
      const root = await load(table);
      expect(unsent(root)).toContain('Delete it?');
      expect(unsent(root)).toContain('Yes');
      expect(unsent(root), 'never under the new wording').not.toContain('Keep it?');
    });

    it('short form, the picked option was taken out: the line stays, with the label he picked', async () => {
      const US_ONLY: readonly FormField[] = [
        { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'US' }] },
        FIELDS[1] as FormField,
      ];
      const table = setup(roundOf('answered', { region: 'US' }, undefined, US_ONLY), 'agenda', 'answered');
      const daemon = table.runtime.connection.daemonId;
      keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { region: 'EU' }));
      const root = await load(table);
      expect(unsent(root)).toContain('Which region?');
      expect(unsent(root)).toContain('EU');
    });

    it('short form, the question was taken out: the line stays', async () => {
      const table = setup(
        roundOf('answered', { region: 'US' }, undefined, [FIELDS[0] as FormField]),
        'agenda',
        'answered',
      );
      const daemon = table.runtime.connection.daemonId;
      keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { note: 'A word for the ferret' }));
      const root = await load(table);
      expect(unsent(root)).toContain('Anything else?');
      expect(unsent(root)).toContain('A word for the ferret');
    });

    it('long form: the title he answered under comes from the kept entry, never from the new page', async () => {
      const page = {
        ...longPage(),
        sections: [{ id: 'colour', title: 'The paint', body: 'Pick a colour for the gate.' }],
      };
      const table = setup(roundOf('answered', { colour: 'Blue' }, page), 'agenda', 'answered');
      const daemon = table.runtime.connection.daemonId;
      keep(
        `${daemon}/A9/item/1`,
        JSON.stringify({
          form: keepForm(LONG_FIELDS, { colour: 'Red' }),
          sig: {},
          titles: { colour: 'The colour' },
          wrote: {},
        }),
      );
      const root = await load(table);
      expect(unsent(root)).toContain('The colour');
      expect(unsent(root)).toContain('Red');
      expect(unsent(root)).not.toContain('The paint');
    });

    it('long form, the question taken out: its words are still shown', async () => {
      const page = { ...longPage(), sections: [SECTIONS[0]] };
      const table = setup(
        roundOf('answered', { colour: 'Blue' }, page, [LONG_FIELDS[0] as FormField]),
        'agenda',
        'answered',
      );
      const daemon = table.runtime.connection.daemonId;
      keep(
        `${daemon}/A9/item/1`,
        JSON.stringify({
          form: keepForm(LONG_FIELDS, { note: 'My thought about it' }),
          sig: {},
          titles: { note: 'A note' },
          wrote: {},
        }),
      );
      const root = await load(table);
      expect(unsent(root)).toContain('A note');
      expect(unsent(root)).toContain('My thought about it');
    });
  });

  it('the OLDER kind of form is not read here (its answer may have been delivered later by the outbox): known, a later piece', async () => {
    const table = setup(roundOf('answered', { region: 'US' }), 'agenda', 'answered');
    const daemon = table.runtime.connection.daemonId;
    keep(`${daemon}/A9/form`, keepForm(FIELDS, { note: 'Words for an older form' }));
    const root = await load(table);
    expect(unsent(root)).toBe('');
  });

  describe('a long form whose BODY was reworded while its title stayed', () => {
    const section = (body: string) => ({ id: 'colour', title: 'The tree', body });
    const entry = (oldBody: string) =>
      JSON.stringify({
        form: keepForm(LONG_FIELDS, { colour: 'Red' }),
        sig: { colour: wordsOf(section(oldBody)) },
        titles: { colour: 'The tree' },
        wrote: {},
      });
    const closed = (body: string, taken: string) =>
      setup(
        roundOf('answered', { colour: taken }, { ...longPage(), sections: [section(body)] }, [
          LONG_FIELDS[0] as FormField,
        ]),
        'agenda',
        'answered',
      );

    it('the machine took the same pick for the new body: his old pick is still shown, said to be for an earlier wording', async () => {
      const table = closed('Keep it?', 'Red');
      keep(`${table.runtime.connection.daemonId}/A9/item/1`, entry('Cut it down?'));
      const root = await load(table);
      expect(unsent(root)).toContain('Typed for an earlier wording of “The tree”:');
      expect(unsent(root)).toContain('Red');
    });

    it('the machine took another pick: the same sentence, never a bare "The tree: Red"', async () => {
      const table = closed('Keep it?', 'Blue');
      keep(`${table.runtime.connection.daemonId}/A9/item/1`, entry('Cut it down?'));
      const root = await load(table);
      expect(unsent(root)).toContain('Typed for an earlier wording of “The tree”:');
      expect(unsent(root)).toContain('Red');
    });

    it('the body is the same: as before (the same pick taken hides it, another pick shows it plainly)', async () => {
      const same = closed('Cut it down?', 'Red');
      keep(`${same.runtime.connection.daemonId}/A9/item/1`, entry('Cut it down?'));
      expect(unsent(await load(same))).toBe('');
      await mounted?.unmount();
      const other = closed('Cut it down?', 'Blue');
      keep(`${other.runtime.connection.daemonId}/A9/item/1`, entry('Cut it down?'));
      const root = await load(other);
      expect(unsent(root)).toContain('The tree');
      expect(unsent(root)).not.toContain('earlier wording');
      expect(unsent(root)).toContain('Red');
    });
  });

  describe('brought into view: once, only when the item closes under him, never while he types in the message box', () => {
    /** The sheet is what scrolls on this page: count every time it is put back to its top. */
    const spy = (root: HTMLElement) => {
      const seen = { scrolls: 0 };
      const sheet = root.querySelector('.fy-ask-sheet') as HTMLElement;
      Object.defineProperty(sheet, 'scrollTop', {
        configurable: true,
        get: () => 0,
        set: (value: number) => {
          if (value === 0) seen.scrolls += 1;
        },
      });
      return seen;
    };
    const onBlock = (): boolean => document.activeElement?.getAttribute('data-ask-unsent') === '';
    const halfFill = async (root: HTMLElement): Promise<void> => {
      const row = [
        ...(root.querySelector('[data-form-field="region"]') as HTMLElement).querySelectorAll<HTMLElement>(
          'label, button',
        ),
      ].find(each => each.textContent?.includes('EU'));
      await interact(() => (row?.querySelector<HTMLInputElement>('input') ?? row)?.click());
      flushKept();
    };

    it('closes under him: the sheet goes back to its top once, and the block takes the focus', async () => {
      const table = setup(roundOf('open'));
      const root = await load(table);
      const seen = spy(root);
      await halfFill(root);
      closeElsewhere(table, { region: 'US' });
      table.world.changed();
      await spin(30);
      expect(unsent(root)).toContain(LINE);
      expect(seen.scrolls, 'once').toBe(1);
      expect(onBlock()).toBe(true);
      table.world.changed();
      await spin(30);
      expect(seen.scrolls, 'a later re-read moves nothing').toBe(1);
    });

    it('a page opened on an item that was already closed moves nothing and takes no focus', async () => {
      const table = setup(roundOf('answered', { region: 'US' }), 'agenda', 'answered');
      keep(`${table.runtime.connection.daemonId}/A9/form/1`, keepForm(FIELDS, { region: 'EU' }));
      const root = await load(table);
      expect(unsent(root)).toContain(LINE);
      expect(onBlock()).toBe(false);
    });

    it('while words are in the message box when it closes: no scroll and the focus stays', async () => {
      const table = setup(roundOf('open'));
      // Words already wait in the page's own message box (kept on this device) when the item closes.
      keep(`${table.runtime.connection.daemonId}/A9/words`, 'Typing to the ferret');
      const root = await load(table);
      const seen = spy(root);
      await halfFill(root);
      closeElsewhere(table, { region: 'US' });
      table.world.changed();
      await spin(30);
      expect(unsent(root)).toContain(LINE);
      expect(seen.scrolls).toBe(0);
      expect(onBlock()).toBe(false);
    });

    it('words in the message box when it closes, then the box is emptied: no late jump, the focus stays', async () => {
      const table = setup(roundOf('answered', { region: 'US' }), 'agenda', 'answered');
      const daemon = table.runtime.connection.daemonId;
      keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { region: 'EU' }));
      // One component that stays mounted while only the "typing" signal changes (the box is emptied).
      let setTyping: (value: boolean) => void = () => undefined;
      const Host = () => {
        const [typing, set] = useState(true);
        setTyping = set;
        return (
          <UnsentWords
            closedHere
            daemon={daemon}
            hidden={false}
            id="A9"
            owner={table.runtime.store}
            round={roundOf('answered', { region: 'US' }) as never}
            typing={typing}
          />
        );
      };
      // The item has closed while words are in the box: the block shows, nothing moves.
      mounted = await mountShell(<Host />);
      await spin(10);
      expect(unsent(mounted.container as HTMLElement), 'the block shows').toContain(LINE);
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      // The box is emptied: still nothing moves and the focus stays where he writes.
      await interact(() => setTyping(false));
      await spin(10);
      expect(document.activeElement, 'no late jump').toBe(input);
      input.remove();
    });
  });

  it('an input item shows nothing, even if something sits under its keys', async () => {
    const table = setup(roundOf('answered', { region: 'US' }), 'input', 'answered');
    const daemon = table.runtime.connection.daemonId;
    keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { region: 'EU' }));
    keep(`${daemon}/A9/words`, 'a secret-looking word');
    const root = await load(table);
    expect(unsent(root)).toBe('');
  });

  it('the page that sent its own answer shows nothing', async () => {
    const table = setup(roundOf('open'));
    const root = await load(table);
    const row = [
      ...(root.querySelector('[data-form-field="region"]') as HTMLElement).querySelectorAll<HTMLElement>(
        'label, button',
      ),
    ].find(each => each.textContent?.includes('EU'));
    await interact(() => (row?.querySelector<HTMLInputElement>('input') ?? row)?.click());
    await click(root, '[data-form-send]');
    await spin(20);
    flushKept();
    expect(unsent(root)).toBe('');
    expect(globalThis.localStorage.getItem(KEPT_STORAGE_KEY) ?? '').not.toContain('A9/form/1');
  });

  it('Copy says Copied; when the browser refuses, the words stay selectable and the page says so', async () => {
    const table = setup(roundOf('answered', { region: 'US' }), 'agenda', 'answered');
    const daemon = table.runtime.connection.daemonId;
    keep(`${daemon}/A9/form/1`, keepForm(FIELDS, { region: 'EU', note: 'Tell the ferret to wait' }));
    const root = await load(table);
    const written: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    const copy = [...root.querySelectorAll<HTMLElement>('[data-ask-unsent] button')].find(
      each => each.textContent === 'Copy',
    );
    await interact(() => copy?.click());
    await spin(10);
    expect(written[0]).toContain('Tell the ferret to wait');
    expect(unsent(root)).toContain('Copied');
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => Promise.reject(new Error('refused')) },
    });
    const again = [...root.querySelectorAll<HTMLElement>('[data-ask-unsent] button')].find(
      each => each.textContent === 'Copied',
    );
    await interact(() => again?.click());
    await spin(10);
    expect(root.querySelector('[data-ask-unsent-refused]')?.textContent).toContain('Select the words');
  });
});
