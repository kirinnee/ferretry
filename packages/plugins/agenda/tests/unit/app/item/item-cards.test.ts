/** WHICH CARDS STAND OVER THE TABS, in what colour, and where what is needed goes. Pure; made-up words only. */
import { describe, expect, test } from 'bun:test';
import { MAX_OVERVIEW_TEXT } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import { itemTop, needPlace, toneOf, withTones } from '../../../../app/lib/item-cards.ts';
import { itemPageOf } from '../../../../app/lib/item-page.ts';

const card = (label: string, text: string) => ({ label, text });
const round = (words: Record<string, unknown>, page?: Record<string, unknown>, after = 'I paint it.') =>
  ({
    agenda: {
      title: 'The gate',
      premise: '',
      whereWeAre: '',
      context: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: { type: 'got-it' }, after }],
      ...words,
    },
    action: { type: 'got-it' },
    ...(page === undefined ? {} : { page: { type: 'choice', leftOut: [], tabs: [], ...page } }),
  }) as unknown as AgendaRound;
const top = (read: AgendaRound, over: { readonly notWanted?: boolean; readonly boxed?: boolean } = {}) =>
  itemTop({ round: read, page: itemPageOf(read), title: 'The gate', notWanted: false, boxed: false, ...over });

describe('the colour of a card', () => {
  test('goes by its name, and by its place when nobody foresaw the name, so two beside each other are never alike', () => {
    for (const [name, tone] of [
      ['What I need from you', 'need'],
      ['What I needed from you', 'need'],
      ['Risk', 'risk'],
      ['Cost', 'risk'],
      ['Where we are', 'where'],
      ['Decided before', 'premise'],
      ['Still open', 'premise'],
      ['Context', 'context'],
      ['You wanted', 'context'],
    ] as const)
      expect([name, toneOf(name, 0)]).toEqual([name, tone]);
    const three = withTones([card('Garden', 'a'), card('Kitchen', 'b'), card('Shed', 'c')]);
    expect(new Set(three.map(each => each.tone)).size).toBe(3);
  });
});

describe('the cards of an item', () => {
  test('stand as the ferret picked them; "About" and, where nobody asked for it, "You wanted" are the context', () => {
    const cards = [card('You wanted', 'A calm gate.'), card('Risk', 'It is final.')];
    const read = round({ whereWeAre: 'It is bare.' }, { overview: cards });
    expect(top(read).cards).toEqual(cards);
    expect(top(read, { notWanted: true }).cards[0]?.label).toBe('Context');
    expect(top(round({ whereWeAre: 'x' }, { overview: [card('About', 'A gate.')] })).cards[0]?.label).toBe('Context');
  });

  test('one that says the title or another card again is left out, never "My idea" and never one with words under More', () => {
    const cards = [card('Context', 'The gate.'), card('Now', 'It is bare.'), card('Premise', 'it is BARE')];
    const read = top(round({ whereWeAre: 'More.\n\nPick one.' }, { overview: cards }));
    expect(read.cards.map(each => each.label)).toEqual(['Now']);
    expect(read.inTitle).toBe(true);
    const kept = [card('My idea', 'The gate.'), { ...card('Context', 'The gate.'), more: 'make it nice' }];
    const all = top(round({ whereWeAre: 'More.\n\nPick one.' }, { overview: kept }));
    expect([all.cards, all.inTitle]).toEqual([kept, false]);
  });

  test('a ferret that picked none gets where it stands, and no word is said twice or lost', () => {
    const read = top(round({ whereWeAre: 'It is bare.\n\nThe paint is dry.\n\nPick one.' }, { overview: [] }));
    expect(read).toEqual({ cards: [card('Where we are', 'It is bare.')], told: 'The paint is dry.', inTitle: false });
    const long = `${'The paint peels at the hinges. '.repeat(12)}End.`;
    expect(long.length).toBeGreaterThan(MAX_OVERVIEW_TEXT);
    const whole = top(round({ whereWeAre: `${long}\n\nPick one.` }, { overview: [] }));
    expect(whole).toEqual({ cards: [], told: long, inTitle: false });
  });

  test('an answer that begins with the person’s words: they stand under More, and the first plain paragraph is the card', () => {
    const now =
      '> make it green\n> and quick\n\n> and the fence\n\nThe gate is green.\n\nThe fence is next.\n\nPick one.';
    expect(top(round({ whereWeAre: now }, { overview: [] }))).toEqual({
      cards: [{ label: 'Where we are', text: 'The gate is green.', more: 'make it green\nand quick\nand the fence' }],
      told: 'The fence is next.',
      inTitle: false,
    });
    // Nothing but their words: no card, and they stand in "Now" as they were written.
    const only = { type: 'got-it', overview: [] };
    expect(top(round({ whereWeAre: '> make it green' }, only))).toEqual({
      cards: [],
      told: '> make it green',
      inTitle: false,
    });
  });

  test('news with one text and nothing after it keeps that text in "Now": a tab is never empty', () => {
    const page = { type: 'got-it', overview: [] };
    expect(top(round({ whereWeAre: 'It is painted.' }, page, 'Nothing more.'))).toEqual({
      cards: [],
      told: 'It is painted.',
      inTitle: false,
    });
    expect(top(round({ whereWeAre: 'It is painted.' }, page)).cards).toHaveLength(1);
  });

  test('what a yes rests on stands in its box and is no card', () => {
    const read = round({ premise: 'He may open the shed.', whereWeAre: 'It is shut.' });
    expect(top(read).cards.map(each => each.label)).toEqual(['Context', 'Where we are']);
    expect(top(read, { boxed: true }).cards.map(each => each.label)).toEqual(['Where we are']);
    // A part of the program writes the same words for both: they stand in the box alone.
    const same = round({ premise: 'He may open the shed.', whereWeAre: 'He may open the shed.' });
    expect(top(same, { boxed: true }).cards).toEqual([]);
  });

  test('one name stands once: beside a Context of the ferret’s own, "About" and "You wanted" are the Background', () => {
    const labels = (names: readonly string[]) =>
      top(round({ whereWeAre: 'x' }, { overview: names.map(name => card(name, `${name} is said.`)) }), {
        notWanted: true,
      }).cards.map(each => each.label);
    expect(labels(['You wanted', 'Context'])).toEqual(['Background', 'Context']);
    expect(labels(['About', 'You wanted', 'Risk'])).toEqual(['Context', 'Background', 'Risk']);
    // Three that all want one name: none stands twice.
    expect(labels(['Context', 'About', 'You wanted'])).toEqual(['Context', 'Background', 'More background']);
  });
});

describe('what is needed', () => {
  const two = [card('Context', 'A gate.'), card('Risk', 'It is final.')];
  test('has a card while there is room and it fits one, stands in "Now" else, and is not said again', () => {
    expect(needPlace(two, undefined)).toBeUndefined();
    expect(needPlace(two, 'Pick one.')).toBe('card');
    expect(needPlace([...two, card('Premise', 'It is old.')], 'Pick one.')).toBe('now');
    expect(needPlace(two, `${'Pick one of them. '.repeat(20)}End.`)).toBe('now');
    expect(needPlace(two, 'Pick one:\n- red\n- blue')).toBe('now');
    expect(needPlace([card('What I need from you', 'Say when.')], 'Pick one.')).toBe('now');
    expect(needPlace([...two, card('Your turn', 'Pick one.')], 'pick one')).toBe('said');
  });
});
