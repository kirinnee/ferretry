/**
 * The words after `fy setting set`, read once for `fy` and for the card: what one side accepts the other shows, and a
 * request with one wrong part asks for nothing at all.
 */
import { describe, expect, test } from 'bun:test';
import {
  allowedValues,
  changeLabel,
  readSettingRequests,
  settable,
  type SettingChange,
  steppedValue,
  valueLabel,
} from '../../../manifest/index.ts';

const range = { kind: 'number', min: 0.8, max: 2, step: 0.1, less: 'slower', more: 'faster', unit: 'x' } as const;
const speed = settable('voice.speed', { where: 'device', title: 'Reading speed', says: ['fast'], value: range });
const aloud = settable('voice.read-aloud', {
  where: 'device',
  title: 'Read replies aloud',
  says: [],
  value: { kind: 'switch' },
});
const voice = settable('voice.voice', {
  where: 'device',
  title: 'Voice',
  says: [],
  value: { kind: 'named', maxLength: 20 },
});
const mode = settable('look.mode', {
  where: 'device',
  title: 'Light or dark',
  says: ['dark'],
  value: {
    kind: 'choice',
    options: [
      { id: 'light', label: 'Light' },
      { id: 'dark', label: 'Dark' },
    ],
  },
});
const size = settable('look.text-size', {
  where: 'device',
  title: 'Text size',
  says: [],
  value: {
    kind: 'choice',
    options: [
      { id: 'default', label: 'Default' },
      { id: 'large', label: 'Large' },
    ],
    less: 'smaller',
    more: 'bigger',
  },
});
const all = [speed, aloud, voice, mode, size];

const asked = (...words: string[]) => {
  const read = readSettingRequests(words, all);
  return read.ok ? read.requests.map(({ decl, change }) => [decl.name, change]) : read.problem;
};
const value = (text: string): SettingChange => ({ kind: 'value', value: text });
const step = (by: number): SettingChange => ({ kind: 'step', by });

describe('readSettingRequests', () => {
  test.each([
    [['voice.speed', '1.2'], 'voice.speed', value('1.2')],
    [['voice.speed', '1'], 'voice.speed', value('1.0')],
    [['voice.speed', '1.5x'], 'voice.speed', value('1.5')],
    [['voice.speed', 'slower'], 'voice.speed', step(-0.1)],
    [['voice.speed', 'faster'], 'voice.speed', step(0.1)],
    [['voice.speed', '-0.3'], 'voice.speed', step(-0.3)],
    [['voice.speed=+0.3'], 'voice.speed', step(0.3)],
    [['voice.speed', '--by', '-0.3'], 'voice.speed', step(-0.3)],
    [['--by=0.3', 'voice.speed'], 'voice.speed', step(0.3)],
    [['voice.read-aloud', 'ON'], 'voice.read-aloud', value('on')],
    [['look.mode', 'Dark'], 'look.mode', value('dark')],
    [['look.text-size', 'bigger'], 'look.text-size', step(1)],
    [['voice.voice', 'Anna (Enhanced)'], 'voice.voice', value('Anna (Enhanced)')],
  ])('reads %j', (words, name, change) => {
    expect(asked(...words)).toEqual([[name, change]]);
  });

  test('reads several at once, in both spellings; a setting named twice keeps its last value', () => {
    expect(asked('look.mode=dark', 'voice.read-aloud', 'off', 'look.mode=light')).toEqual([
      ['voice.read-aloud', value('off')],
      ['look.mode', value('light')],
    ]);
  });

  test.each([
    [[], 'name a setting and its value'],
    [['voice.speed'], 'voice.speed needs a value: 0.8 to 2.0, slower, faster'],
    [['voice.speed', '3'], 'does not take "3"; it takes 0.8 to 2.0, slower, faster'],
    [['voice.speed', '-0'], 'does not take "-0"'],
    [['voice.speed', '1.2; rm'], 'does not take'],
    [['voice.speed', '1e0'], 'does not take'],
    [['voice.voice', 'x'.repeat(200)], `does not take "${'x'.repeat(60)}…"; it takes a name`],
    [['voice.read-aloud', 'yes'], 'it takes on, off'],
    [['look.mode', 'blue'], 'it takes light, dark'],
    [['voice.voice', ' '], 'a name of at most 20 characters'],
    [['voice.voice', 'x'.repeat(21)], 'a name of at most 20 characters'],
    [['voice.voice', 'Anna\nPress Allow'], 'a name of at most 20 characters'],
    [['voice.volume', 'louder'], 'there is no setting "voice.volume"; the nearest are voice.speed, voice.read-aloud'],
    [['volume', 'louder'], 'there is no setting "volume"'],
    [['look.mode', 'dark', 'voice.speed=9'], 'does not take "9"'],
    [['look.mode', '--by', '1'], 'cannot move by "1"'],
    [['voice.speed', '--by', '0'], 'cannot move by "0"'],
    [['voice.speed', '--by'], 'cannot move by ""'],
    [['look.mode=dark', 'voice.speed', '--by', '1'], '--by goes with one setting'],
  ])('refuses %j with a sentence, and asks for nothing', (words, said) => {
    expect(asked(...words)).toContain(said);
  });
});

describe('steppedValue', () => {
  test('moves from the value in force and stays inside the range', () => {
    expect(steppedValue(range, '1.1', -0.1)).toBe('1.0');
    expect(steppedValue(range, '0.8', -0.1)).toBe('0.8');
    expect(steppedValue(range, '1.9', 0.5)).toBe('2.0');
    expect(steppedValue(range, 'broken', 0.1)).toBe('0.9');
  });

  test('moves along a list of choices, and stops at its ends', () => {
    const { value } = size;
    if (value.kind !== 'choice') throw new Error('the list is a choice');
    expect(steppedValue(value, 'default', 1)).toBe('large');
    expect(steppedValue(value, 'large', 1)).toBe('large');
    expect(steppedValue(value, 'default', -1)).toBe('default');
  });
});

describe('the words a person reads', () => {
  test('a value and what a setting takes', () => {
    expect([
      valueLabel(speed, '1.0'),
      valueLabel(aloud, 'on'),
      valueLabel(mode, 'dark'),
      valueLabel(voice, 'Anna'),
    ]).toEqual(['1.0x', 'On', 'Dark', 'Anna']);
    expect(all.map(allowedValues)).toEqual([
      '0.8 to 2.0, slower, faster',
      'on, off',
      'a name of at most 20 characters',
      'light, dark',
      'default, large, smaller, bigger',
    ]);
  });

  test('a change says its direction, or its value', () => {
    expect(changeLabel({ decl: speed, change: { kind: 'step', by: -0.3 } })).toBe('Reading speed: slower (−0.3)');
    expect(changeLabel({ decl: size, change: { kind: 'step', by: 1 } })).toBe('Text size: bigger');
    expect(changeLabel({ decl: mode, change: { kind: 'value', value: 'dark' } })).toBe('Light or dark: Dark');
  });
});
