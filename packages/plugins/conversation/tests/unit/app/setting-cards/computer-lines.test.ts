/**
 * What a card may say about a setting a ferret changed on the computer: the command's words decide which and to what, and
 * what was printed can add only a value the setting could really have had.
 */
import { describe, expect, test } from 'bun:test';
import { settingAnswerLine, settingMark } from '@ferretry/kernel/manifest';
import type { ToolCall } from '../../../../app/chat/transcript-entries.ts';
import { computerChanges, stateOfChange } from '../../../../app/setting-cards/computer-lines.ts';
import { AT_ONCE, DEPTH, held, ROUTING, SPEED } from './card-kit.ts';

const HERE = [held(SPEED, '1.1').here, AT_ONCE, DEPTH, ROUTING];
const answer = (name: string, old: string | null, value?: string): string =>
  settingAnswerLine({ name, old, ...(value === undefined ? {} : { value }) });
const changes = (command: string, printed: string, more: Partial<NonNullable<ToolCall['result']>> = {}) =>
  computerChanges(
    {
      kind: 'tool',
      tools: [{ key: 'k1', use: { name: 'Bash', input: { command } }, result: { text: printed, ...more } }],
    },
    HERE,
  );
const said = (command: string, printed: string, more?: Partial<NonNullable<ToolCall['result']>>) =>
  changes(command, printed, more).flatMap(change =>
    change.settings.map(each => [each.here.decl.name, each.old, each.value]),
  );

const SET = 'fy setting set helpers.at-once 3';

describe('computerChanges', () => {
  test('takes what was there from the answer, also from Codex and beside other commands', () => {
    const line = answer('helpers.at-once', '5', '3');
    expect(said(SET, `${line}\nChanged.`)).toEqual([['helpers.at-once', '5', '3']]);
    expect(said(`cd app && ${SET}`, `Chunk ID: 1\nOutput:\n${line}`)).toEqual([['helpers.at-once', '5', '3']]);
    expect(said('fy setting set helpers.at-once fewer', answer('helpers.at-once', null, '19'))).toEqual([
      ['helpers.at-once', null, '19'],
    ]);
    expect(said("fy setting set helpers.routing 'plans: A'", answer('helpers.routing', 'old'))).toEqual([
      ['helpers.routing', 'old', 'plans: A'],
    ]);
  });

  test('settings of one save stand together', () => {
    const printed = [answer('helpers.at-once', '5', '3'), answer('helpers.depth', '2', '1')].join('\n');
    const found = changes('fy setting set helpers.at-once=3 helpers.depth=1', printed);
    expect(found.map(change => [change.file, change.settings.length])).toEqual([['packs.yaml', 2]]);
  });

  test.each([
    ['a value the command did not ask for', SET, answer('helpers.at-once', '5', '90')],
    ['another setting', SET, answer('helpers.depth', '2', '1')],
    ['a step to a value it can not have', 'fy setting set helpers.at-once more', answer('helpers.at-once', '5', '900')],
    ['no answer: it was so already, or it never ran', SET, 'Nothing is changed: it is so already.'],
    ['a setting of the device', 'fy setting set voice.speed 1.0', answer('voice.speed', '1.1', '1.0')],
  ])('draws nothing for %s', (_what, command, printed) => {
    expect(changes(command, printed)).toEqual([]);
  });

  test.each([
    ['its value came from the shell', 'fy setting set helpers.routing "$(cat new.txt)"'],
    ['it ran inside a script file', 'bash change.sh'],
    ['it stands beside one that was read', `${SET} && fy setting set helpers.routing "$NEW"`],
  ])('a command it can not read is told by its answer: %s', (_what, command) => {
    const mark = settingMark('plans: B');
    const printed = [
      answer('helpers.at-once', '5', '3'),
      settingAnswerLine({ name: 'helpers.routing', old: 'plans: A', mark }),
    ];
    const found = changes(command, printed.join('\n')).flatMap(change =>
      change.settings.map(each => [each.here.decl.name, each.old, each.value, each.mark, change.told]),
    );
    expect(found).toContainEqual(['helpers.routing', 'plans: A', undefined, mark, true]);
    expect(found.filter(([name]) => name === 'helpers.at-once')).toHaveLength(1);
  });

  test.each([
    ['a value the setting can not have', answer('helpers.at-once', '5', '900')],
    ['an old value it can not have had', answer('helpers.at-once', '-4', '3')],
    ['a text without its mark', answer('helpers.routing', 'plans: A')],
    ['a setting of the device', answer('voice.speed', '1.1', '1.0')],
    ['no setting at all', answer('helpers.shoes', '5', '3')],
  ])('a told change is not taken for %s', (_what, printed) => {
    expect(changes('bash change.sh', printed)).toEqual([]);
  });

  test('a command that failed changed nothing', () => {
    expect(changes(SET, answer('helpers.at-once', '5', '3'), { isError: true })).toEqual([]);
  });

  test('an old value the setting can not have had is not offered back', () => {
    expect(said(SET, answer('helpers.at-once', '-4', '3'))).toEqual([['helpers.at-once', undefined, '3']]);
  });

  test('an answer the chat cut short still says what was asked, with nothing to put back', () => {
    expect(said(SET, 'fy-setting {"name":"helpers.at-once","ol', { omitted: 900 })).toEqual([
      ['helpers.at-once', undefined, '3'],
    ]);
  });
});

describe('stateOfChange', () => {
  test('a text known by its mark alone is told from every other text', () => {
    const change = { here: ROUTING, value: undefined, mark: settingMark('plans: B'), old: 'plans: A' };
    const of = (prompt: string) => stateOfChange(change, { root: { routing: { prompt } }, state: 'ok' }).state;
    expect([of('plans: B'), of('plans: A'), of('plans: C')]).toEqual(['applied', 'back', 'other']);
  });

  const state = (old: string | null | undefined, root: unknown) =>
    stateOfChange({ here: AT_ONCE, value: '3', old }, { root, state: 'ok' });
  test.each([
    ['5', { limits: { interactiveChildren: 3 } }, 'applied', '3'],
    ['5', { limits: { interactiveChildren: 5 } }, 'back', '5'],
    [null, {}, 'back', '20'],
    ['5', { limits: { interactiveChildren: 8 } }, 'other', '8'],
    // The key was there with the very value a missing key means: gone is not the same as put back.
    [null, { limits: { interactiveChildren: 20 } }, 'other', '20'],
    [undefined, { limits: { interactiveChildren: 5 } }, 'other', '5'],
  ] as const)('with %p before and %p now: %s', (old, root, expected, now) => {
    expect(state(old, root)).toEqual({ state: expected, now });
  });
});
