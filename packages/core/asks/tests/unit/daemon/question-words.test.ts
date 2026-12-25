import { describe, expect, test } from 'bun:test';
import { wordsOfAdd, wordsOfAgenda, wordsOfItem, wordsOfTopic } from '../../../daemon/lib/question-words.ts';

/** The whole question of a ferret that works by itself, as plain lines. Made-up ferret words. */
describe('wordsOfAdd', () => {
  test('the subject, reason, what to do and context, then every choice and every form field with its options', () => {
    const words = wordsOfAdd({
      subject: 'Which colour?',
      why: 'The shed needs paint.',
      howToResolve: 'Pick one.',
      context: '- primed already',
      ask: { kind: 'multiple-choice', options: [{ label: 'Red' }, { label: 'Green', description: 'moss' }] },
      fields: [
        { id: 'size', type: 'one', label: 'How big?', options: [{ label: 'Small' }, { label: 'Large' }] },
        { id: 'note', type: 'text', label: 'Anything else?' },
        { id: 'x', type: 'text', name: 'Named only' },
        { id: 'y', type: 'text' },
      ],
    });
    expect(words.split('\n')).toEqual([
      'Which colour?',
      'The shed needs paint.',
      'Pick one.',
      '- primed already',
      'Choices: Red / Green',
      'Field: How big? (Small / Large)',
      'Field: Anything else?',
      'Field: Named only',
      'Field: y',
    ]);
  });

  test('an ask with no options, no fields, and blank or missing parts says only what is there', () => {
    expect(wordsOfAdd({ subject: ' Ship it? ', why: '', ask: { kind: 'permission' }, fields: 'nope' })).toBe(
      'Ship it?',
    );
    expect(wordsOfAdd({})).toBe('');
    expect(
      wordsOfAdd({ ask: { kind: 'multiple-choice', options: [{ label: ' ' }, 7, 'Yes'] }, fields: [3, null] }),
    ).toBe('Choices: Yes');
  });
});

describe('wordsOfItem, wordsOfTopic, wordsOfAgenda', () => {
  test('an item: what it is, where things stand, what it needs, its steps and what comes after', () => {
    expect(
      wordsOfItem({
        title: 'Three jobs',
        about: 'The frame.',
        where: 'Level.',
        need: 'Tick them.',
        steps: [{ id: 'a', text: 'Check the base' }, 'Fit the braces', { id: 'b' }, 3],
        after: 'Then the roof.',
      }).split('\n'),
    ).toEqual([
      'Three jobs',
      'The frame.',
      'Level.',
      'Tick them.',
      'Step: Check the base',
      'Step: Fit the braces',
      'Then the roof.',
    ]);
  });

  test('a topic: title, premise and every tab', () => {
    expect(
      wordsOfTopic({ title: 'Shed', premise: 'Build it.', tabs: [{ title: 'Plan', body: 'Frame first.' }, 4] }).split(
        '\n',
      ),
    ).toEqual(['Shed', 'Build it.', 'Plan', 'Frame first.']);
  });

  test('a whole agenda: title, premise, where things stand and each round with its choices and fields', () => {
    const words = wordsOfAgenda({
      title: 'Spec ready',
      premise: 'The spec is done.',
      whereWeAre: 'Waiting on you.',
      rounds: [
        {
          action: {
            why: 'Friday deploys are risky.',
            options: [
              { id: 'now', label: 'Ship now' },
              { id: 'mon', label: 'Ship Monday' },
            ],
            fields: [{ id: 'f', type: 'text', label: 'Why?' }],
          },
          after: 'It goes out.',
        },
        { action: {} },
        'not a round',
      ],
    });
    expect(words.split('\n')).toEqual([
      'Spec ready',
      'The spec is done.',
      'Waiting on you.',
      'Round 1: Friday deploys are risky.',
      'Round 1: It goes out.',
      'Round 1 choices: Ship now / Ship Monday',
      'Round 1 field: Why?',
    ]);
  });
});
