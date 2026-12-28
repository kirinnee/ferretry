/** What was typed for an earlier round, in the round that is open now: which field takes it, what waits for the message box, what is dropped. */

import { describe, expect, it } from 'bun:test';
import { boxWords, carryWords, leftTyped, longEntryOf, withoutLeft } from '../../../app/lib/carry-words.ts';
import { type FormField, keepForm, readKept } from '../../../app/lib/form-values.ts';

const text = (id: string, label: string): FormField => ({ id, type: 'text', label });
const yes = (id: string, label: string): FormField => ({ id, type: 'yesno', label });
const carry = (
  now: readonly FormField[],
  was: readonly (readonly [readonly FormField[], Record<string, string | readonly string[]>])[],
  current = '',
) => {
  const raw = carryWords({
    fields: now,
    current,
    earlier: was.map(([fields, draft]) => ({ raw: keepForm(fields, draft), taken: {} })),
  });
  const kept = readKept(raw ?? '');
  return { draft: kept?.draft, before: kept?.before, left: leftTyped(raw ?? '') };
};

describe('typed words in the next round', () => {
  it('the same id and kind takes a text, also under another question', () => {
    expect(carry([text('a', 'What now?')], [[[text('a', 'What then?')], { a: 'Beans' }]])).toEqual({
      draft: { a: 'Beans' },
      before: ['a'],
      left: [],
    });
  });

  it('another id: the one field with the same label and kind; with two of them nothing is guessed', () => {
    const was = [[[text('a', 'Which seeds?')], { a: 'Beans' }]] as const;
    expect(carry([text('b', 'Which seeds?')], was).draft).toEqual({ b: 'Beans' });
    const two = carry([text('b', 'Which seeds?'), text('c', 'Which seeds?')], was);
    expect([two.draft, two.left]).toEqual([{}, [{ id: 'a', question: 'Which seeds?', answer: 'Beans' }]] as never);
  });

  it('another kind under the same id, or no field at all: the words are left with their old question', () => {
    const was = [[[text('a', 'Which seeds?')], { a: 'Beans' }]] as const;
    for (const now of [[yes('a', 'Which seeds?')], []])
      expect(boxWords(carry(now, was).left)).toBe('Which seeds?\nBeans');
  });

  it('a pick stays under the same question only: a Yes never stands under one that was turned round, and is no words either', () => {
    const was = [[[yes('a', 'Delete it?')], { a: 'Yes' }]] as const;
    expect(carry([yes('a', 'Delete it?')], was).draft).toEqual({ a: 'Yes' });
    expect(carry([yes('a', 'Keep it?')], was)).toEqual({ draft: {}, before: undefined, left: [] });
  });

  it('two rounds back: the newest stands in the field, the older words wait for the box; what he answered now is not touched', () => {
    const field = [text('a', 'Which seeds?')];
    const both = [
      [field, { a: 'Peas' }],
      [field, { a: 'Beans' }],
    ] as const;
    const back = carry(field, both);
    expect([back.draft, boxWords(back.left)]).toEqual([{ a: 'Peas' }, 'Which seeds?\nBeans']);
    const now = carry(field, both, keepForm(field, { a: 'Leeks' }));
    expect(now.draft).toEqual({ a: 'Leeks' });
    expect(now.before).toBeUndefined();
    expect(boxWords(now.left)).toBe('Which seeds?\nPeas\n\nWhich seeds?\nBeans');
  });

  it('a blank text brings nothing, and the same words left by two rounds are left once', () => {
    expect(carry([], [[[text('a', 'Which seeds?')], { a: '   ' }]]).left).toEqual([]);
    const was = [[text('a', 'Which seeds?')], { a: 'Beans' }] as const;
    expect(boxWords(carry([], [was, was]).left)).toBe('Which seeds?\nBeans');
  });

  it('what the machine took is not brought back: the same text, the same picks in any order; other picks are', () => {
    const many: FormField = {
      id: 'm',
      type: 'many',
      label: 'Which?',
      options: [{ label: 'Peas' }, { label: 'Leeks' }],
    };
    const back = (kept: Record<string, string | readonly string[]>, taken: Record<string, unknown>) =>
      readKept(
        carryWords({
          fields: [many, text('a', 'Note')],
          current: '',
          earlier: [{ raw: keepForm([many, text('a', 'Note')], kept), taken }],
        }) ?? '',
      )?.draft;
    expect(back({ m: ['Peas', 'Leeks'], a: 'Oil it ' }, { m: ['Leeks', 'Peas'], a: 'Oil it' })).toEqual({});
    expect(back({ m: ['Peas'], a: 'Oil it' }, { m: ['Leeks'], a: ['Oil it'] })).toEqual({ m: ['Peas'], a: 'Oil it' });
  });

  it('a kept question that cannot be read any more brings nothing, and the ones beside it still do', () => {
    const good = JSON.parse(keepForm([text('a', 'Which seeds?')], { a: 'Beans' })) as {
      shapes: string[];
      draft: unknown;
    };
    const raw = JSON.stringify({ ...good, shapes: ['not json', '[1,2,3]', ...good.shapes] });
    const next = carryWords({ fields: [text('a', 'Which seeds?')], current: '', earlier: [{ raw, taken: {} }] });
    expect(readKept(next ?? '')?.draft).toEqual({ a: 'Beans' });
  });

  it('nothing kept: nothing to write', () => {
    expect(carryWords({ fields: [], current: '', earlier: [{ raw: 'not json', taken: {} }] })).toBeUndefined();
  });
});

describe('a long form', () => {
  const fields = [yes('a', 'The hedge'), text('b', 'The path')];
  const sections = (hedge: string) => ({ sig: { a: hedge, b: 'p' }, titles: { a: 'The hedge', b: 'The path' } });
  const raw = JSON.stringify({
    form: keepForm(fields, { a: 'Yes', b: 'Gravel' }),
    sig: { a: 'cut', b: 'old' },
    titles: { a: 'The hedge', b: 'The path' },
    wrote: { c: { title: 'The gate', text: 'Paint it' } },
  });
  const into = (hedge: string) =>
    carryWords({ fields, sections: sections(hedge), current: '', earlier: [{ raw, taken: {} }] }) ?? '';

  it('a pick stays while the words of its section are the same; a text stays anyway; a long text that lost its question is left', () => {
    expect(readKept(longEntryOf(into('cut')).form)?.draft).toEqual({ a: 'Yes', b: 'Gravel' });
    expect(readKept(longEntryOf(into('keep')).form)?.draft).toEqual({ b: 'Gravel' });
    expect(boxWords(leftTyped(into('cut')))).toBe('The gate\nPaint it');
  });

  it('an entry with parts of another shape is read for what is right in it', () => {
    const odd = JSON.stringify({
      form: '',
      sig: 'x',
      titles: [1],
      wrote: { a: { title: 1 }, b: { title: 'The gate', text: 'Oil' } },
    });
    expect(longEntryOf(odd)).toEqual({
      form: '',
      sig: {},
      titles: {},
      wrote: { b: { title: 'The gate', text: 'Oil' } },
    });
    expect(withoutLeft('not json')).toBe('not json');
    // Only a long text that lost its question: nothing is left of the entry once the box holds it.
    expect(withoutLeft(odd)).toBe('');
  });

  it('once the box holds what was left, the entry keeps only the fields; an entry with none is gone', () => {
    const after = withoutLeft(into('cut'));
    expect(leftTyped(after)).toEqual([]);
    expect(readKept(longEntryOf(after).form)).toMatchObject({ draft: { a: 'Yes', b: 'Gravel' }, before: ['a', 'b'] });
    expect(withoutLeft(keepForm([], {}, [{ id: 'a', question: 'Q', answer: 'A' }]))).toBe('');
  });
});
