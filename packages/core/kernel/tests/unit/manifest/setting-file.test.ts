/**
 * A computer's setting is one key of a file: read as a word, written without touching any other key, and told to the chat
 * in one line that is believed only as far as it can be read.
 */
import { describe, expect, test } from 'bun:test';
import {
  fileWithSetting,
  settable,
  settingAnswerLine,
  settingAnswersIn,
  settingMark,
  settingInFile,
} from '../../../manifest/index.ts';

const many = settable('helpers.at-once', {
  where: 'computer',
  title: 'Helpers at once',
  says: [],
  value: { kind: 'number', min: 0, max: 100, step: 1 },
  stored: { file: 'packs.yaml', key: ['limits', 'interactiveChildren'], unset: '20' },
});
const mode = settable('agenda.mode', {
  where: 'computer',
  title: 'Agenda mode',
  says: [],
  value: { kind: 'switch' },
  stored: { file: 'agenda.yaml', key: ['agendaMode'], unset: 'on' },
});
const routing = settable('helpers.routing', {
  where: 'computer',
  title: 'Routing',
  says: [],
  value: { kind: 'text', maxLength: 50 },
  stored: { file: 'packs.yaml', key: ['routing', 'prompt'], clears: [['routing', 'suggested']] },
});

describe('settingInFile', () => {
  test('gives the value as a word, or what a file without the key means', () => {
    expect(settingInFile(many, { limits: { interactiveChildren: 5 } })).toEqual({ absent: false, value: '5' });
    expect(settingInFile(many, undefined)).toEqual({ absent: true, value: '20' });
    expect(settingInFile(many, { limits: null })).toEqual({ absent: true, value: '20' });
    expect(settingInFile(mode, { agendaMode: false })).toEqual({ absent: false, value: 'off' });
    expect(settingInFile(routing, {})).toEqual({ absent: true });
  });

  test.each([
    ['another kind of value', { limits: { interactiveChildren: 'five' } }],
    ['a number no word of it can say', { limits: { interactiveChildren: 2.5 } }],
  ])('has no word for %s, and does not round it', (_what, root) => {
    expect(settingInFile(many, root)).toEqual({ absent: false });
  });
});

describe('fileWithSetting', () => {
  test('changes one key and keeps every other one', () => {
    const root = { enabled: true, limits: { interactiveChildren: 5, maxDepth: 3 } };
    expect(fileWithSetting(many, root, '8')).toEqual({
      enabled: true,
      limits: { interactiveChildren: 8, maxDepth: 3 },
    });
    expect(root.limits.interactiveChildren).toBe(5);
    expect(fileWithSetting(mode, undefined, 'off')).toEqual({ agendaMode: false });
  });

  test('without a value the key goes again, and a mapping it leaves empty with it', () => {
    expect(fileWithSetting(many, { enabled: true, limits: { interactiveChildren: 5 } }, null)).toEqual({
      enabled: true,
    });
    expect(fileWithSetting(many, { limits: { interactiveChildren: 5, maxDepth: 3 } }, null)).toEqual({
      limits: { maxDepth: 3 },
    });
    expect(fileWithSetting(many, { enabled: true }, null)).toEqual({ enabled: true });
  });

  test('takes along what only spoke of the old value', () => {
    const root = { routing: { prompt: 'old', suggested: { via: 'x' } } };
    expect(fileWithSetting(routing, root, 'new')).toEqual({ routing: { prompt: 'new' } });
  });
});

describe('the answer line', () => {
  test('comes back whole, a text of several lines on one line', () => {
    const answers = [
      { name: 'helpers.at-once', old: null, value: '5' },
      { name: 'helpers.routing', old: 'plans: "A"\nchores: B', mark: settingMark('plans: B') },
    ];
    const lines = answers.map(settingAnswerLine);
    expect(lines.every(line => !line.includes('\n'))).toBe(true);
    expect(settingAnswersIn(`Output:\n${lines.join('\n')}\nChanged.`)).toEqual(answers);
  });

  test('a mark is short, and another text has another one', () => {
    const texts = ['', 'a', 'b', 'ab', 'ba', 'plans: A', 'plans: B', 'plans: A ', 'x'.repeat(1_200), 'x'.repeat(1_199)];
    const marks = texts.map(settingMark);
    expect(new Set(marks).size).toBe(texts.length);
    expect(texts.map(settingMark)).toEqual(marks);
    expect(marks.every(mark => mark.length <= 11)).toBe(true);
  });

  test.each([
    'fy-setting {"name":"helpers.at-once"',
    'fy-setting {"name":4,"old":null}',
    'fy-setting {"name":"a.b","old":7}',
    'fy-setting {"name":"a.b","old":null,"mark":7}',
    'fy-setting null',
    'nothing here',
  ])('reads nothing out of %s', printed => {
    expect(settingAnswersIn(printed)).toEqual([]);
  });
});
