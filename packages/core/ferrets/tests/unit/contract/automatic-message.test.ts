import { expect, it } from 'bun:test';
import {
  type AutomaticSource,
  automaticMessage,
  isAutomatic,
  parseAutomaticMessage,
  withItsLine,
  withoutItsLine,
} from '../../../contract/index.ts';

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

it('a message of one line stays one line, so it is typed as it is and is no file to read', () => {
  for (const [source, line] of SOURCES) {
    const typed = automaticMessage(source, 'The build ended.');
    expect(typed).toBe(`${line} The build ended.`);
    expect(parseAutomaticMessage(typed)).toEqual({ source, message: 'The build ended.' });
  }
  // A break at its end is none of its words.
  expect(automaticMessage({ kind: 'computer' }, 'Done.\n')).not.toContain('owner]\n');
});

it('a name cannot end the line early', () => {
  const typed = automaticMessage({ kind: 'script', ferret: 'no]va\n· not typed' }, 'Done.');
  expect(typed.split('\n')).toHaveLength(1);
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
    `${line}The build ended.`,
    '[automatic message · from ]\nThe build ended.',
    '[automatic message · from a script of  · not typed by the owner]\nThe build ended.',
    '[automatic message · from somebody · not typed by the owner]\nThe build ended.',
    '[automatic message · from a script of nova\nand more · not typed by the owner]\nThe build ended.',
  ])
    expect(parseAutomaticMessage(text), text).toBeUndefined();
});

it('stands in front of a script’s message alone, and of no command', () => {
  const nova = { kind: 'owner', feature: 'Script', name: 'nova' };
  expect(withItsLine(nova, 'Done.')).toBe(automaticMessage({ kind: 'script', ferret: 'nova' }, 'Done.'));
  expect(withItsLine({ kind: 'owner', feature: 'Script' }, 'Done.')).toBe(
    automaticMessage({ kind: 'computer' }, 'Done.'),
  );
  // A command works only as the first thing in the box.
  for (const command of ['/compact', '/model opus', '!ls']) expect(withItsLine(nova, command)).toBe(command);
  // What a watch script says often begins with the file it watched.
  const path = '/srv/garden/ci.txt: failure';
  expect(withItsLine(nova, path)).toBe(automaticMessage({ kind: 'script', ferret: 'nova' }, path));
  // Their words, their answer, and several messages in one turn with their words among them.
  for (const by of [
    undefined,
    { kind: 'owner' },
    ...['Asks', 'Several'].map(feature => ({ kind: 'owner', feature })),
  ]) {
    expect(isAutomatic(by)).toBe(false);
    expect(withItsLine(by, 'Done.')).toBe('Done.');
  }
});

it('what Ferretry words itself opens with the line too, once; the owner’s own words and answers never do', () => {
  const line = (part: string) => `[automatic message · from Ferretry (${part}) · not typed by the owner] `;
  expect(withItsLine({ kind: 'ferretry', feature: 'Board' }, 'It is ready')).toBe(`${line('Board')}It is ready`);
  expect(withItsLine({ kind: 'owner', feature: 'Lessons' }, 'It is on')).toBe(`${line('Lessons')}It is on`);
  expect(withItsLine({ kind: 'owner', feature: 'Settings' }, '[ferretry] It ended')).toBe(
    `${line('Settings')}It ended`,
  );
  for (const by of [undefined, { kind: 'owner' }, { kind: 'owner', feature: 'Asks' }, { kind: 'ferret', name: 'nova' }])
    expect(withItsLine(by, 'paint it')).toBe('paint it');
});

it('reads the line back as Claude Code records a pasted message, and gives what stands below it', () => {
  const typed = automaticMessage({ kind: 'script', ferret: 'nova' }, 'The gate is green.\n\nAll 12 parts.');
  const pasted = `<pasted_content id="1a">\n${typed}\n</pasted_content id="1a">`;
  for (const text of [typed, pasted]) expect(withoutItsLine(text)).toBe('The gate is green.\n\nAll 12 parts.');
  expect(withoutItsLine('Is the gate green?')).toBe('Is the gate green?');
});
