import { describe, expect, it } from 'bun:test';
import {
  answeredCount,
  type FormField,
  formReply,
  isAnswered,
  keepForm,
  keptQuestions,
  readKept,
  restoreDraft,
  unchangedFieldIds,
  withAnswer,
} from '../../../app/lib/form-values.ts';

const FIELDS = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'alerts', type: 'many', label: 'Which alerts?', options: [{ label: 'Page' }, { label: 'Mail, daily' }] },
  { id: 'restart', type: 'yesno', label: 'Restart at night?' },
  { id: 'note', type: 'text', label: 'Anything else?' },
] as unknown as readonly FormField[];

describe('the reply of a form', () => {
  it('leaves an unanswered field OUT, sends a pick-many as a list and trims text', () => {
    let draft = withAnswer({}, 'region', 'EU');
    draft = withAnswer(draft, 'alerts', ['Mail, daily', 'Page']);
    draft = withAnswer(draft, 'note', '  hello ');
    expect(formReply(FIELDS, draft)).toEqual({
      type: 'form',
      values: { region: 'EU', alerts: ['Page', 'Mail, daily'], note: 'hello' },
    });
    expect(formReply(FIELDS, {})).toEqual({ type: 'form', values: {} });
  });

  it('never sends an empty string, a blank text, an empty list or a value the field does not offer', () => {
    const draft = { region: 'Mars', alerts: [], restart: 'Maybe', note: '   ' };
    expect(formReply(FIELDS, draft).values).toEqual({});
    expect(answeredCount(FIELDS, draft)).toEqual({ answered: 0, total: 4 });
    expect(isAnswered(FIELDS[2] as FormField, { restart: 'Yes' })).toBe(true);
  });

  it('counts what is answered, and taking a pick back removes it', () => {
    const draft = withAnswer(withAnswer({}, 'restart', 'No'), 'region', 'US');
    expect(answeredCount(FIELDS, draft)).toEqual({ answered: 2, total: 4 });
    expect(withAnswer(draft, 'restart', undefined)).toEqual({ region: 'US' });
  });
});

describe('what is kept', () => {
  it('gives back every answer for the same form and nothing for a broken text', () => {
    const draft = withAnswer({}, 'region', 'EU');
    expect(restoreDraft(FIELDS, readKept(keepForm(FIELDS, draft)))).toEqual({ draft, changed: false });
    expect(readKept('not json')).toBeUndefined();
    expect(readKept('')).toBeUndefined();
    // Good JSON that is not a kept form is nothing either.
    for (const other of [
      'null',
      '{"shapes":"a","draft":{}}',
      '{"shapes":[1],"draft":{}}',
      '{"shapes":["a"],"draft":["b"]}',
    ])
      expect(readKept(other)).toBeUndefined();
    expect(restoreDraft(FIELDS, undefined)).toEqual({ draft: {}, changed: false });
  });

  it('keeps only the answers of fields whose id, type and options are the same, and says the form changed', () => {
    const draft = { region: 'EU', alerts: ['Page'], restart: 'Yes' };
    const kept = readKept(keepForm(FIELDS, draft));
    const rewritten = [
      { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
      { id: 'alerts', type: 'many', label: 'Which alerts?', options: [{ label: 'Page' }, { label: 'SMS' }] },
      { id: 'restart', type: 'text', label: 'Restart?' },
    ] as unknown as readonly FormField[];
    expect(restoreDraft(rewritten, kept)).toEqual({ draft: { region: 'EU' }, changed: true });
  });

  it('treats the same field with another question as another field: Delete it? turned Keep it? keeps no Yes', () => {
    const ask = (label: string) => [{ id: 'gone', type: 'yesno', label }] as unknown as readonly FormField[];
    const kept = readKept(keepForm(ask('Delete it?'), { gone: 'Yes' }));
    expect(restoreDraft(ask('Delete it?'), kept)).toEqual({ draft: { gone: 'Yes' }, changed: false });
    expect(restoreDraft(ask('Keep it?'), kept)).toEqual({ draft: {}, changed: true });
  });

  it('treats an option whose label stayed but whose meaning changed as another option', () => {
    const before = [
      {
        id: 'pick',
        type: 'one',
        label: 'Which?',
        options: [{ label: 'Use existing', description: 'the old bucket' }, { label: 'New' }],
      },
    ] as unknown as readonly FormField[];
    const after = [
      {
        id: 'pick',
        type: 'one',
        label: 'Which?',
        options: [{ label: 'Use existing', description: 'the staging bucket' }, { label: 'New' }],
      },
    ] as unknown as readonly FormField[];
    const kept = readKept(keepForm(before, { pick: 'Use existing' }));
    expect(restoreDraft(after, kept)).toEqual({ draft: {}, changed: true });
  });

  it('says nothing changed when nothing had been answered', () => {
    const kept = readKept(keepForm(FIELDS, {}));
    expect(restoreDraft(FIELDS.slice(0, 2), kept).changed).toBe(false);
  });
});

describe('the words of a kept draft, question by question (the question as it was when he answered)', () => {
  it('reads the old question from the kept shape, joins a pick-many, and skips blanks, damaged shapes and fields with no draft', () => {
    const kept = readKept(keepForm(FIELDS, { region: 'EU', alerts: ['Page', 'Mail, daily'], note: '   ' }));
    expect(keptQuestions(kept as NonNullable<typeof kept>)).toEqual([
      { id: 'region', question: 'Which region?', answer: 'EU' },
      { id: 'alerts', question: 'Which alerts?', answer: 'Page, Mail, daily' },
    ]);
    const damaged = { shapes: ['not json', '"text"', '[1,2,3]', ...(kept?.shapes ?? [])], draft: { region: 'EU' } };
    expect(keptQuestions(damaged)).toEqual([{ id: 'region', question: 'Which region?', answer: 'EU' }]);
  });

  it('says which fields are still the very question the draft was made for', () => {
    const kept = readKept(keepForm(FIELDS, { region: 'EU' })) as NonNullable<ReturnType<typeof readKept>>;
    const reworded = FIELDS.map(field =>
      field.id === 'region' ? { ...field, label: 'Where to?' } : field,
    ) as unknown as readonly FormField[];
    expect([...unchangedFieldIds(FIELDS, kept)].sort()).toEqual(['alerts', 'note', 'region', 'restart']);
    expect([...unchangedFieldIds(reworded, kept)].sort()).toEqual(['alerts', 'note', 'restart']);
  });
});
