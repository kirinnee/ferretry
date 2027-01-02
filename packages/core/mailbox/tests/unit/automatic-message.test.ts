import { expect, it } from 'bun:test';
import { type AutomaticSource, automaticMessage, parseAutomaticMessage } from '../../contract/index.ts';

const SOURCES: readonly (readonly [AutomaticSource, string])[] = [
  [{ kind: 'script', ferret: 'nova' }, '[automatic message · from a script of nova · not typed by the owner]'],
  [{ kind: 'computer' }, '[automatic message · from a script on this computer · not typed by the owner]'],
  [{ kind: 'ferretry', part: 'Board' }, '[automatic message · from Ferretry (Board) · not typed by the owner]'],
  [{ kind: 'ferretry' }, '[automatic message · from Ferretry · not typed by the owner]'],
];

it('says in one line where it comes from, and reads back as it was written', () => {
  for (const [source, line] of SOURCES) {
    const typed = automaticMessage(source, 'The build ended.\n\nTwo rows are red.');
    expect(typed).toBe(`${line}\nThe build ended.\n\nTwo rows are red.`);
    expect(parseAutomaticMessage(typed)).toEqual({ source, message: 'The build ended.\n\nTwo rows are red.' });
  }
});

it('a name cannot end the line early', () => {
  const typed = automaticMessage({ kind: 'script', ferret: 'no]va\n· not typed' }, 'Done.');
  expect(typed.split('\n')).toHaveLength(2);
  expect(parseAutomaticMessage(typed)).toEqual({
    source: { kind: 'script', ferret: 'no va not typed' },
    message: 'Done.',
  });
});

it('takes nothing off a message that only looks like one', () => {
  const line = '[automatic message · from a script of nova · not typed by the owner]';
  for (const text of [
    'The build ended.',
    `Look: ${line}\nThe build ended.`,
    line,
    '[automatic message · from ]\nThe build ended.',
    '[automatic message · from a script of  · not typed by the owner]\nThe build ended.',
    '[automatic message · from somebody · not typed by the owner]\nThe build ended.',
    '[automatic message · from a script of nova\nand more · not typed by the owner]\nThe build ended.',
  ])
    expect(parseAutomaticMessage(text), text).toBeUndefined();
});
