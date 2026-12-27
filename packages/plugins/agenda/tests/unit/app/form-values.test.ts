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
  untouched,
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
    expect(restoreDraft(FIELDS, readKept(keepForm(FIELDS, draft)))).toEqual({
      draft,
      left: [],
      before: [],
      changed: false,
    });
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
    expect(restoreDraft(FIELDS, undefined)).toEqual({ draft: {}, left: [], before: [], changed: false });
  });

  it('keeps only the answers of fields whose id, type and options are the same, and says the form changed', () => {
    const draft = { region: 'EU', alerts: ['Page'], restart: 'Yes' };
    const kept = readKept(keepForm(FIELDS, draft));
    const rewritten = [
      { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
      { id: 'alerts', type: 'many', label: 'Which alerts?', options: [{ label: 'Page' }, { label: 'SMS' }] },
      { id: 'restart', type: 'text', label: 'Restart?' },
    ] as unknown as readonly FormField[];
    // Nothing typed or picked is erased: what did not stay goes beside the draft, with its OLD question.
    expect(restoreDraft(rewritten, kept)).toEqual({
      draft: { region: 'EU' },
      left: [
        { id: 'alerts', question: 'Which alerts?', answer: 'Page', picked: true },
        { id: 'restart', question: 'Restart at night?', answer: 'Yes', picked: true },
      ],
      before: [],
      changed: true,
    });
  });

  it('treats the same field with another question as another field: Delete it? turned Keep it? keeps no Yes', () => {
    const ask = (label: string) => [{ id: 'gone', type: 'yesno', label }] as unknown as readonly FormField[];
    const kept = readKept(keepForm(ask('Delete it?'), { gone: 'Yes' }));
    expect(restoreDraft(ask('Delete it?'), kept)).toEqual({
      draft: { gone: 'Yes' },
      left: [],
      before: [],
      changed: false,
    });
    // ...but his Yes is not erased: it waits beside the form under the OLD question, never filled in.
    expect(restoreDraft(ask('Keep it?'), kept)).toEqual({
      draft: {},
      left: [{ id: 'gone', question: 'Delete it?', answer: 'Yes', picked: true }],
      before: [],
      changed: true,
    });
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
    expect(restoreDraft(after, kept)).toEqual({
      draft: {},
      left: [{ id: 'pick', question: 'Which?', answer: 'Use existing', picked: true }],
      before: [],
      changed: true,
    });
  });

  it('keeps a typed text under its reworded question, and says it is from before until he touches it', () => {
    const note = (label: string) => [{ id: 'note', type: 'text', label }] as unknown as readonly FormField[];
    const back = restoreDraft(
      note('Anything about the gate?'),
      readKept(keepForm(note('Anything else?'), { note: 'Oil it' })),
    );
    expect(back).toEqual({ draft: { note: 'Oil it' }, left: [], before: ['note'], changed: true });
    expect(formReply(note('x'), back.draft, back.before)).toEqual({
      type: 'form',
      values: { note: 'Oil it' },
      fromBefore: ['note'],
    });
    expect(untouched(back.before, back.draft, { note: 'Oil it twice' })).toEqual([]);
  });

  it('a kept question that cannot be read any more keeps no text and breaks nothing', () => {
    const note = [{ id: 'note', type: 'text', label: 'Anything else?' }] as unknown as readonly FormField[];
    const back = restoreDraft(note, { shapes: ['not json', '[1]'], draft: { note: 'Oil it' } });
    expect(back).toMatchObject({ draft: {}, before: [], changed: true });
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
      { id: 'region', question: 'Which region?', answer: 'EU', picked: true },
      { id: 'alerts', question: 'Which alerts?', answer: 'Page, Mail, daily', picked: true },
    ]);
    const damaged = { shapes: ['not json', '"text"', '[1,2,3]', ...(kept?.shapes ?? [])], draft: { region: 'EU' } };
    expect(keptQuestions(damaged)).toEqual([{ id: 'region', question: 'Which region?', answer: 'EU', picked: true }]);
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

describe('words left behind by a reworded question stay in the same entry', () => {
  const ask = (label: string) => [{ id: 'gone', type: 'yesno', label }] as unknown as readonly FormField[];

  it('an entry written by today’s app (no left part) is read, and an entry with one is read by an app that ignores it', () => {
    const today = JSON.stringify({ shapes: ask('Delete it?').map(() => '[]'), draft: {} });
    expect(readKept(today)).toEqual({ shapes: ['[]'], draft: {} });
    const mine = keepForm(ask('Keep it?'), {}, [{ id: 'gone', question: 'Delete it?', answer: 'Yes', picked: true }]);
    expect(readKept(mine)?.left).toEqual([{ id: 'gone', question: 'Delete it?', answer: 'Yes', picked: true }]);
    // The shape of the entry is today's plus one optional part.
    expect(Object.keys(JSON.parse(mine) as object).sort()).toEqual(['draft', 'left', 'shapes']);
    expect(Object.keys(JSON.parse(keepForm(ask('Keep it?'), {})) as object).sort()).toEqual(['draft', 'shapes']);
    // A damaged left part is nothing, not an error.
    expect(readKept('{"shapes":["a"],"draft":{},"left":[{"id":1}]}')?.left).toBeUndefined();
  });

  it('reworded twice: both stay, newest first; and a later same-shape read keeps them', () => {
    const first = restoreDraft(ask('Keep it?'), readKept(keepForm(ask('Delete it?'), { gone: 'Yes' })));
    const kept2 = readKept(keepForm(ask('Keep it?'), { gone: 'No' }, first.left));
    const second = restoreDraft(ask('Is it staying?'), kept2);
    expect(second.left).toEqual([
      { id: 'gone', question: 'Keep it?', answer: 'No', picked: true },
      { id: 'gone', question: 'Delete it?', answer: 'Yes', picked: true },
    ]);
    // The form has not changed again: what was left stays left.
    const same = restoreDraft(ask('Keep it?'), readKept(keepForm(ask('Keep it?'), {}, first.left)));
    expect(same).toEqual({ draft: {}, left: first.left, before: [], changed: false });
    // The same words are not added twice.
    expect(restoreDraft(ask('Is it staying?'), readKept(keepForm(ask('Keep it?'), {}, first.left))).left).toEqual(
      first.left,
    );
  });

  it('a field that is gone altogether leaves its words; blanks leave nothing', () => {
    const both = [
      ...ask('Delete it?'),
      { id: 'note', type: 'text', label: 'Anything?' },
    ] as unknown as readonly FormField[];
    const kept = readKept(keepForm(both, { gone: 'Yes', note: '  ' }));
    expect(restoreDraft(ask('Delete it?'), kept).left).toEqual([]);
    const withNote = readKept(keepForm(both, { note: 'A word' }));
    expect(restoreDraft(ask('Delete it?'), withNote).left).toEqual([
      { id: 'note', question: 'Anything?', answer: 'A word' },
    ]);
  });
});
