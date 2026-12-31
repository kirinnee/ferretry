import { describe, expect, test } from 'bun:test';
import type { Question } from '../../../../contract/index.ts';
import type { Instant } from '@ferretry/std';
import { agendaAnswers, carriesFormWords } from '../../../../daemon/questions/lib/agenda-answer.ts';

const option = (label: string) => ({ label });
/** A tabbed form: pick one, pick many, then a free-text question (no options). */
const FORM: Question = {
  format: 1,
  toolUseId: 't1',
  header: 'Mode',
  text: 'Which mode?',
  options: [option('Fast'), option('Slow')],
  multiple: false,
  more: [
    {
      header: 'Channels',
      text: 'Which channels?',
      options: [option('Mail'), option('Page'), option('A, B')],
      multiple: true,
    },
    { header: 'Why', text: 'Why?', options: [], multiple: false },
  ],
  askedAt: '2026-11-14T01:00:00.000Z' as Instant,
};
const SINGLE: Question = { ...FORM, more: undefined };

describe('an Agenda answer, as the answers the question form is driven with', () => {
  test("a form answer maps field N to question N: a pick, several picks and the owner's own words", () => {
    const mapped = agendaAnswers(FORM, { values: { '1': 'Fast', '2': 'Mail, Page', '3': 'Because it is useful' } });

    expect(mapped).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Fast'] },
        { kind: 'selection', labels: ['Mail', 'Page'] },
        { kind: 'other', text: 'Because it is useful' },
      ],
    });
  });

  test('a label that itself holds a comma is read whole, and words the options do not account for stay words', () => {
    expect(agendaAnswers(FORM, { values: { '1': 'Fast', '2': 'A, B, Mail', '3': 'x' } })).toMatchObject({
      ok: true,
      answers: [{}, { kind: 'selection', labels: ['A, B', 'Mail'] }, {}],
    });
    expect(agendaAnswers(FORM, { values: { '1': 'Medium', '2': 'Mail, Fax', '3': 'x' } })).toMatchObject({
      ok: true,
      answers: [{ kind: 'other', text: 'Medium' }, { kind: 'other', text: 'Mail, Fax' }, {}],
    });
  });

  test('a question the owner left blank is answered skipped, so the form still goes in one go', () => {
    expect(agendaAnswers(FORM, { values: { '1': 'Slow' } })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Slow'] },
        { kind: 'other', text: 'skipped' },
        { kind: 'other', text: 'skipped' },
      ],
    });
  });

  test('a field the question does not have is refused, not dropped', () => {
    expect(agendaAnswers(FORM, { values: { '1': 'Fast', '9': 'x' } })).toEqual({
      ok: false,
      reason: 'the answer names a field (9) the question does not have',
    });
  });

  test('a reply (a card that could not be a form) answers one question directly', () => {
    expect(agendaAnswers(SINGLE, { text: ' Slow ' })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Slow'] }],
    });
    expect(agendaAnswers(SINGLE, { text: 'neither' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: 'neither' }],
    });
  });

  test('a reply to several questions must number its answers, and an unnumbered one is refused', () => {
    expect(agendaAnswers(FORM, { text: '1. Fast\n2. Mail, Page\n3. Because\nit helps' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Fast'] },
        { kind: 'selection', labels: ['Mail', 'Page'] },
        { kind: 'other', text: 'Because\nit helps' },
      ],
    });
    expect(agendaAnswers(FORM, { text: 'Fast and mail' })).toMatchObject({ ok: false });
    expect(agendaAnswers(FORM, { text: '2. a\n1. b' })).toMatchObject({ ok: false });
  });
});

describe('an Agenda answer in the numbered lines the card makes of a form', () => {
  const ONE: Question = {
    ...FORM,
    header: 'Part 1',
    text: 'Which colour shall the gate have?',
    options: [option('Green'), option('Blue')],
    more: undefined,
  };
  const SEVERAL: Question = {
    ...FORM,
    header: 'Part 1',
    text: 'Which colour shall the gate have?',
    options: [option('Green'), option('Blue')],
    more: [{ header: 'Part 2', text: 'Which tools?', options: [option('Rake'), option('Spade')], multiple: true }],
  };

  test('words alone beside a skipped field are the answer, and the numbered lines are never typed as words', () => {
    expect(agendaAnswers(ONE, { text: '1. Part 1: (skipped)\n\na dark red like the old barn 390' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: 'a dark red like the old barn 390' }],
    });
    expect(agendaAnswers(ONE, { text: '1. Part 1: (skipped)\n\nline one\nline two' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: 'line one\nline two' }],
    });
  });

  test('a pick is the pick, several picks and a skipped part are read by the exact lines', () => {
    expect(agendaAnswers(ONE, { text: '1. Part 1: Blue' })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Blue'] }],
    });
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\n2. Part 2: Rake, Spade' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'selection', labels: ['Rake', 'Spade'] },
      ],
    });
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\n2. Part 2: (skipped)' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'other', text: 'skipped' },
      ],
    });
  });

  test('words beside a pick, or beside several parts, are the pick through the form and the words after it as a message', () => {
    expect(agendaAnswers(ONE, { text: '1. Part 1: Blue\n\nbut a darker one' })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Blue'] }],
      followedBy: 'but a darker one',
    });
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\n2. Part 2: Rake\n\nand a ladder' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'selection', labels: ['Rake'] },
      ],
      followedBy: 'and a ladder',
    });
    // Nothing picked in several parts: each part is skipped and the words follow, never typed into a part.
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: (skipped)\n2. Part 2: (skipped)\n\nonly this' })).toEqual({
      ok: true,
      answers: [
        { kind: 'other', text: 'skipped' },
        { kind: 'other', text: 'skipped' },
      ],
      followedBy: 'only this',
    });
  });

  test('a value with a line break is that value; what begins like the card but does not fit to its end is refused, never typed', () => {
    expect(agendaAnswers(ONE, { text: '1. Part 1: line one\nline two' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: 'line one\nline two' }],
    });
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\n2. Part 2: Rake\nand a ladder' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Blue'] },
        { kind: 'other', text: 'Rake\nand a ladder' },
      ],
    });
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\nsecond line of one\n2. Part 2: Rake' })).toEqual({
      ok: true,
      answers: [
        { kind: 'other', text: 'Blue\nsecond line of one' },
        { kind: 'selection', labels: ['Rake'] },
      ],
    });
    for (const text of [
      '1. Part 1: Blue',
      '1. Part 1: Blue\n2. Part 3: Rake',
      '1. Part 1: Blue\n2. Part 2: Rake\nmore\n\n',
    ]) {
      const mapped = agendaAnswers(SEVERAL, { text });
      if (text.endsWith('\n\n')) expect(mapped).toMatchObject({ ok: true });
      else expect(mapped).toMatchObject({ ok: false, reason: expect.stringContaining('begins like') });
    }
  });

  test('a reply that only begins like those lines is still a reply: another name, a missing line, a line out of order', () => {
    expect(agendaAnswers(ONE, { text: '1. Colour: Blue' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: '1. Colour: Blue' }],
    });
    // A reply that begins exactly like the card's first line but lacks the rest is refused, never typed as the owner's words.
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue' })).toMatchObject({ ok: false });
    expect(agendaAnswers(SEVERAL, { text: '2. Part 2: Rake\n1. Part 1: Blue' })).toMatchObject({ ok: false });
  });

  test('three parts with picks, a pick-many whose label holds a comma, and a part left empty in the middle', () => {
    expect(agendaAnswers(FORM, { text: '1. Mode: Fast\n2. Channels: A, B, Mail\n3. Why: (skipped)' })).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Fast'] },
        { kind: 'selection', labels: ['A, B', 'Mail'] },
        { kind: 'other', text: 'skipped' },
      ],
    });
    expect(
      agendaAnswers(FORM, { text: '1. Mode: Slow\n2. Channels: Mail, Page\n3. Why: because it is useful' }),
    ).toEqual({
      ok: true,
      answers: [
        { kind: 'selection', labels: ['Slow'] },
        { kind: 'selection', labels: ['Mail', 'Page'] },
        { kind: 'other', text: 'because it is useful' },
      ],
    });
  });

  test('a name that holds a colon is read by its whole text, not cut at its first colon', () => {
    const colon: Question = { ...ONE, header: 'Part: one' };
    expect(agendaAnswers(colon, { text: '1. Part: one: Green' })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Green'] }],
    });
    expect(agendaAnswers(colon, { text: '1. Part: one: (skipped)\n\nmy own colour' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: 'my own colour' }],
    });
  });

  test('own words that merely begin with a number are the words, not lines of the card', () => {
    expect(agendaAnswers(ONE, { text: '1. the first thing I want is a dark red' })).toEqual({
      ok: true,
      answers: [{ kind: 'other', text: '1. the first thing I want is a dark red' }],
    });
    expect(agendaAnswers(ONE, { text: '1. Part 1: Blue and more words on the same line\nthen another' })).toMatchObject(
      {
        ok: true,
      },
    );
    // A second line that names another part is not the card's second line: it begins like the card, so it is refused.
    expect(agendaAnswers(SEVERAL, { text: '1. Part 1: Blue\n2. Part 3: Rake' })).toMatchObject({ ok: false });
  });

  test('a question with no header is named by its text without the closing mark', () => {
    const plain: Question = { ...ONE, header: undefined };
    expect(agendaAnswers(plain, { text: '1. Which colour shall the gate have: Green' })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Green'] }],
    });
  });
});

describe('which owner acts carry the owner’s words for a form', () => {
  test('a clarification, a choice or a form’s values are typed; a dismissal, done, rejection and the like are not', () => {
    for (const effect of ['clarify', 'choose']) expect(carriesFormWords({ effect })).toBe(true);
    expect(carriesFormWords({ effect: 'done', values: { '1': 'No' } })).toBe(true);
    for (const effect of ['dismiss', 'done', 'reject', 'needs-info', 'approve', 'good'])
      expect(carriesFormWords({ effect })).toBe(false);
  });
});
