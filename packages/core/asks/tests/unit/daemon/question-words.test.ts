import { describe, expect, test } from 'bun:test';
import { AgendaActionRequestSchema } from '../../../contract/snapshot/agenda.ts';
import { AgendaBodySchema, ItemDocumentSchema, TopicBodySchema } from '../../../contract/v2/index.ts';
import {
  type Bag,
  LONG,
  SKIP_ADD,
  SKIP_AGENDA,
  SKIP_ITEM,
  SKIP_TOPIC,
  wordsOfAdd,
  wordsOfAgenda,
  wordsOfItem,
  wordsOfTopic,
} from '../../../daemon/lib/question-words.ts';

/** The whole question of a ferret that works by itself, as plain lines. Made-up ferret words. */
const lines = (words: string): string[] => words.split('\n');

describe('wordsOfItem: every part of an item reaches the owner', () => {
  test('a CHOICE: its options, the one recommended and why, with what it is and what comes after', () => {
    expect(
      lines(
        wordsOfItem({
          topic: 'A12',
          title: 'Which port?',
          type: 'choice',
          about: 'The shed needs a door.',
          where: 'The frame is up.',
          need: 'Pick one.',
          tabs: [{ id: 'plan', title: 'Plan', body: 'Frame first.' }],
          options: [{ label: '8080', detail: 'the usual' }, { label: '9090' }],
          recommended: '8080',
          why: 'It is free.',
          after: 'Then the roof.',
          urgency: 2,
        }),
      ),
    ).toEqual([
      'Which port?',
      'About: The shed needs a door.',
      'Where: The frame is up.',
      'Need: Pick one.',
      'Tab 1: Plan',
      '  Body: Frame first.',
      'Choices: 8080 (the usual) / 9090',
      'Recommended: 8080',
      'Why: It is free.',
      'After: Then the roof.',
    ]);
  });

  test('a word that says "not-needed" is not said, and a todo says each step with its detail', () => {
    expect(
      lines(
        wordsOfItem({
          title: 'Three jobs',
          type: 'todo',
          about: 'not-needed',
          where: 'Level.',
          need: 'not-needed',
          tabs: 'not-needed',
          steps: [
            { id: 'a', text: 'Check the base', detail: 'With the spirit level.' },
            { id: 'b', text: 'Fit the braces' },
          ],
          after: 'Then the roof.',
        }),
      ),
    ).toEqual([
      'Three jobs',
      'Where: Level.',
      'Step 1: Check the base',
      '  Detail: With the spirit level.',
      'Step 2: Fit the braces',
      'After: Then the roof.',
    ]);
  });

  test('a FORM: each field with its type and options', () => {
    expect(
      lines(
        wordsOfItem({
          title: 'Paint details',
          type: 'form',
          fields: [
            { id: 'size', type: 'one', label: 'How big?', options: [{ label: 'Small' }, { label: 'Large' }] },
            { id: 'note', type: 'text', label: 'Anything else?' },
          ],
        }),
      ),
    ).toEqual([
      'Paint details',
      'Field 1: How big?',
      '  Type: one',
      '  Choices: Small / Large',
      'Field 2: Anything else?',
      '  Type: text',
    ]);
  });

  test('a LONG-FORM: each section with its words and the field to answer; a long body is NAMED, never copied', () => {
    const words = wordsOfItem({
      title: 'Budget',
      type: 'long-form',
      sections: [
        { id: 's1', title: 'Costs', body: 'Short body.', field: { type: 'yesno', label: 'OK?' } },
        { id: 's2', title: 'Long one', body: 'y'.repeat(LONG + 1) },
      ],
      tabs: [
        { id: 'spec', title: 'Spec', body: 'x'.repeat(LONG + 1) },
        { id: 'p', 'from-topic': 'plan' },
        { id: 'w', 'from-work': 'spec', task: 'F12' },
      ],
    });
    expect(lines(words)).toEqual([
      'Budget',
      'Section 1: Costs',
      '  Body: Short body.',
      '  Field:',
      '    Type: yesno',
      '    Label: OK?',
      `Section "Long one": ${String(LONG + 1)} characters, too long to copy here; more in the ferret's section Long one`,
      `Tab "Spec": ${String(LONG + 1)} characters, too long to copy here; more in the ferret's tab Spec`,
      "Tab p: the topic's page plan",
      'Tab w: the spec of &F12',
    ]);
    expect(words).not.toContain('xxxx');
    expect(words).not.toContain('yyyy');
  });

  test('a long section is named, and its FIELD (the question and the choices) is still said', () => {
    expect(
      lines(
        wordsOfItem({
          sections: [
            {
              id: 's1',
              title: 'Costs',
              body: 'c'.repeat(700),
              field: { type: 'one', label: 'Which budget?', options: [{ label: '500' }, { label: '900' }] },
            },
          ],
        }),
      ),
    ).toEqual([
      `Section "Costs": 700 characters, too long to copy here; more in the ferret's section Costs`,
      '  Field:',
      '    Type: one',
      '    Label: Which budget?',
      '    Choices: 500 / 900',
    ]);
  });

  test('a tab exactly as long as the limit is copied whole', () => {
    expect(wordsOfItem({ tabs: [{ id: 'a', title: 'Edge', body: 'e'.repeat(LONG) }] })).toContain('e'.repeat(LONG));
  });
});

describe('wordsOfAdd', () => {
  test('the subject, reason, what to do, premise, recommendation, every choice and every tab', () => {
    expect(
      lines(
        wordsOfAdd({
          action: 'add',
          source: 'agent-raised',
          sourceRef: null,
          subject: 'Which colour?',
          why: 'The shed needs paint.',
          howToResolve: 'Pick one.',
          context: '- primed already',
          ask: { kind: 'multiple-choice', options: [{ label: 'Red' }, { label: 'Green', description: 'moss' }] },
          premise: '- the shed is up',
          recommendation: { decision: 'Green', why: 'It hides dirt.' },
          blockingNow: true,
          tabs: [{ id: 'more', title: 'More', body: 'Long story.' }],
        }),
      ),
    ).toEqual([
      'Which colour?',
      'Why: The shed needs paint.',
      'What to do: Pick one.',
      'Context: - primed already',
      'Ask:',
      '  Choices: Red / Green (moss)',
      'Premise: - the shed is up',
      'Recommendation:',
      '  Decision: Green',
      '  Why: It hides dirt.',
      'Blocking now',
      'Tab 1: More',
      '  Body: Long story.',
    ]);
  });

  test('a multi-line value keeps its lines, and blank or missing parts say nothing', () => {
    expect(
      lines(wordsOfAdd({ subject: 'Ship it?', why: 'Line one\nLine two', howToResolve: '  ', context: null })),
    ).toEqual(['Ship it?', 'Why: Line one', 'Line two']);
    expect(wordsOfAdd({})).toBe('');
  });
});

describe('a list of plain words', () => {
  test('short words read on one line, sentences one to a line, and a list of blanks says nothing', () => {
    expect(
      lines(
        wordsOfAdd({
          steps: ['Open the shed door and look at the floor for damp patches.', 'Tell the owner what you saw.'],
          impact: ['a', 'b'],
          body: ['  ', ''],
        }),
      ),
    ).toEqual([
      'Step 1: Open the shed door and look at the floor for damp patches.',
      'Step 2: Tell the owner what you saw.',
      'Impact: a / b',
    ]);
  });
});

describe('wordsOfTopic and wordsOfAgenda', () => {
  test('a topic with context: title, premise, context and every tab', () => {
    expect(
      lines(
        wordsOfTopic({
          title: 'Shed',
          premise: 'Build it.',
          context: 'Garden, south side.',
          tabs: [{ id: 'plan', title: 'Plan', body: 'Frame first.' }],
          autonomy: 'ask',
          pinned: [],
        }),
      ),
    ).toEqual(['Shed', 'Premise: Build it.', 'Context: Garden, south side.', 'Tab 1: Plan', '  Body: Frame first.']);
  });

  test('a whole agenda: premise, context, where things stand, each round with its choices, and its links', () => {
    expect(
      lines(
        wordsOfAgenda({
          title: 'Spec ready',
          topic: 'A3',
          premise: 'The spec is done.',
          context: 'Notes.',
          whereWeAre: 'Waiting on you.',
          rounds: [
            {
              action: {
                kind: 'choose',
                why: 'Friday deploys are risky.',
                options: [
                  { id: 'now', label: 'Ship now' },
                  { id: 'mon', label: 'Ship Monday' },
                ],
              },
              after: 'It goes out.',
            },
          ],
          links: { tasks: ['F12'], artifacts: [{ kind: 'spec', title: 'The spec', ref: 'docs/spec.md' }] },
        }),
      ),
    ).toEqual([
      'Spec ready',
      'Premise: The spec is done.',
      'Context: Notes.',
      'Where we are: Waiting on you.',
      'Round 1',
      '  Action:',
      '    Why: Friday deploys are risky.',
      '    Choices: Ship now / Ship Monday',
      '  After: It goes out.',
      'Links:',
      '  Tasks: &F12',
      '  Artifact 1: The spec',
      '    Ref: docs/spec.md',
    ]);
  });
});

/**
 * THE NEXT FIELD CANNOT BE FORGOTTEN: each shape's keys are read from its own schema. A key the schema has that is neither SAID below
 * (with the line that shows it) nor in the shape's SKIP table (with its reason) fails here, so a new part fails a test, not the owner.
 */
const keysOf = (schema: unknown): string[] => {
  const seen = schema as { shape?: Bag; def?: { out?: unknown }; options?: readonly unknown[] };
  if (seen.shape !== undefined) return Object.keys(seen.shape);
  if (seen.def?.out !== undefined) return keysOf(seen.def.out);
  throw new Error('a schema with no shape');
};
const addKeys = (): string[] => {
  const options = (AgendaActionRequestSchema as unknown as { options: readonly { shape: Bag }[] }).options;
  const add = options.find(option => (option.shape.action as { value?: string }).value === 'add');
  if (add === undefined) throw new Error('no add request');
  return Object.keys(add.shape);
};

const SAID_ADD = [
  'title',
  'answers',
  'subject',
  'why',
  'context',
  'howToResolve',
  'ask',
  'premise',
  'decided',
  'stillOpen',
  'terms',
  'questions',
  'recommendation',
  'optionDetails',
  'fields',
  'impact',
  'urgency',
  'blockingNow',
  'willBlock',
  'neededBy',
  'links',
  'steps',
  'body',
  'questionAnswer',
  'whereWeAre',
  'tabs',
  'detail',
] as const;
const SAID_ITEM = [
  'newTopic',
  'title',
  'about',
  'where',
  'need',
  'tabs',
  'options',
  'recommended',
  'why',
  'steps',
  'fields',
  'sections',
  'after',
  'links',
] as const;
const SAID_TOPIC = ['title', 'premise', 'context', 'tabs'] as const;
const SAID_AGENDA = ['title', 'premise', 'context', 'whereWeAre', 'rounds', 'links'] as const;

describe('no part can be forgotten', () => {
  const shapes: readonly [string, () => string[], readonly string[], object, (words: Bag) => string][] = [
    ['an agenda add', addKeys, SAID_ADD, SKIP_ADD, wordsOfAdd],
    ['an item', () => keysOf(ItemDocumentSchema), SAID_ITEM, SKIP_ITEM, wordsOfItem],
    ['a topic', () => keysOf(TopicBodySchema), SAID_TOPIC, SKIP_TOPIC, wordsOfTopic],
    ['an agenda', () => keysOf(AgendaBodySchema), SAID_AGENDA, SKIP_AGENDA, wordsOfAgenda],
  ];
  for (const [name, schemaKeys, said, skip, words] of shapes) {
    test(`${name}: every key of its schema is said or skipped for a reason, and every key named here is real`, () => {
      const real = schemaKeys();
      const named = [...said, ...Object.keys(skip)];
      expect(real.filter(key => !named.includes(key))).toEqual([]);
      expect(named.filter(key => !real.includes(key))).toEqual([]);
    });

    test(`${name}: a part given as words is said, a skipped one is not`, () => {
      const given = Object.fromEntries(schemaKeys().map(key => [key, `marker-${key}`]));
      const said_ = words(given);
      for (const key of schemaKeys()) {
        if (key in skip) expect(said_).not.toContain(`marker-${key}`);
        else expect(said_).toContain(`marker-${key}`);
      }
    });
  }
});
