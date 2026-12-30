import { describe, expect, test } from 'bun:test';
import { storedParts, whyItLosesAPart, writtenParts } from '../../../../daemon/lib/topics/asked-parts.ts';

/** WHAT A QUESTION WANTS BESIDE A PRESS, compared with another. Made-up words. */
const text = (label: string) => ({ id: label.toLowerCase().replaceAll(' ', '_'), type: 'text' as const, label });
const one = (label: string, ...options: string[]) => ({
  id: 'x',
  type: 'one' as const,
  label,
  options: options.map(each => ({ label: each })),
});
const form = (...fields: object[]) => writtenParts({ type: 'form', fields } as never);
const todo = (...steps: string[]) =>
  writtenParts({ type: 'todo', steps: steps.map((each, at) => ({ id: `s${String(at)}`, text: each })) } as never);
const press = writtenParts({ type: 'choice' });
const why = (mine: ReturnType<typeof form>, theirs: ReturnType<typeof form>) =>
  whyItLosesAPart({ name: 'yours', parts: mine }, { name: '^A7', parts: theirs });

describe('what a question asks for beside a press', () => {
  test('all of it stands on the other too: the ids, capital letters, spaces and the order say nothing', () => {
    expect(why(press, press)).toBeUndefined();
    const hours = { ...text('opening  Hours'), id: 'other_id' };
    expect(why(form(text('Opening hours')), form(text('Town'), hours))).toBeUndefined();
    expect(why(form(one('Day', 'Monday', 'Friday')), form(one('Day', 'friday', 'Sunday', 'Monday')))).toBeUndefined();
    expect(why(todo('Press Save'), todo('Enter the key', 'press save'))).toBeUndefined();
  });

  test('what would be left out is named, three at most, and a long one is cut', () => {
    const leftOut = ', and ^A7 does not, so an answer there would leave that out';
    expect(why(form(text('Hours'), text('Town')), form(text('Town')))).toBe(
      `yours asks the owner to fill in «Hours»${leftOut}`,
    );
    expect(why(form(text('Hours')), press)).toBe(`yours asks the owner to fill in «Hours»${leftOut}`);
    // The same words of another kind are another field.
    expect(why(form(one('Town', 'North', 'South')), form(text('Town')))).toBe(
      `yours asks the owner to fill in «Town»${leftOut}`,
    );
    expect(why(form(...['A1', 'B2', 'C3', 'D4', 'E5'].map(text)), press)).toContain('«A1», «B2», «C3» and 2 more');
    expect(why(todo(`Carry ${'far '.repeat(40)}`), press)).toMatch(/to do «Carry [far ]+…», and/u);
    expect(why(form(one('Day', 'Monday', 'Friday')), form(one('Day', 'Friday', 'Sunday')))).toBe(
      `yours offers «Monday» for «Day»${leftOut}`,
    );
  });

  test('a plain question does not stand with a form or a to-do either', () => {
    expect(why(press, form(text('Hours')))).toBe(
      '^A7 is a form to fill in and yours asks something else, so an answer there would not answer it',
    );
    expect(why(press, todo('Press Save'))).toContain('^A7 is a list of steps to do and yours asks something else');
  });

  test('read of the sections of a long form, and of an item as it is stored', () => {
    const sections = [
      { id: 'a', title: 'Why', body: 'So.' },
      { id: 'b', title: 'Hours', body: 'When?', field: { type: 'text' } },
      { id: 'c', title: 'Place', body: 'Where?', field: { type: 'text', label: 'Town' } },
    ];
    const long = writtenParts({ type: 'long-form', sections } as never);
    expect(long.map(part => part.words)).toEqual(['Hours', 'Town']);
    expect(writtenParts({ type: 'long-form' })).toEqual([]);
    expect(writtenParts({ type: 'form' })).toEqual([]);
    expect(writtenParts({ type: 'todo' })).toEqual([]);
    const action = { type: 'form', fields: [text('Hours')] };
    const stored = (page: object | undefined, rounds: object[] = [{ action }]) =>
      storedParts({ rounds, page } as never).map(part => `${part.kind} ${part.words}`);
    expect(stored(undefined)).toEqual(['text Hours']);
    expect(stored({ type: 'form' })).toEqual(['text Hours']);
    expect(stored({ type: 'todo', steps: [{ id: 's', text: 'Press Save' }] })).toEqual(['step Press Save']);
    expect(stored(undefined, [])).toEqual([]);
    expect(stored({ type: 'choice' }, [{ action: { type: 'later' } }])).toEqual([]);
  });
});
