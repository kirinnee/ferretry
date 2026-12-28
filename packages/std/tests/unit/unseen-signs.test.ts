import { expect, it } from 'bun:test';
import { everySignSeen, saidUnseen } from '../../src/index.ts';

const named = (text: string): string =>
  saidUnseen(text, sign => `<${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase()}>`);

it('leaves a text whole whose joiners and selectors are part of what is drawn', () => {
  for (const text of [
    '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
    '\u{1F469}\u{1F3FD}\u200D\u{1F680}',
    '\u2764\uFE0F and \u2764\uFE0E',
    '1\uFE0F\u20E3 #\uFE0F\u20E3',
    '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
    '\u0915\u094D\u200D\u0937',
    'one\ttwo\r\nthree\n',
    '\u6C34 and caf\u00E9 \u00A0',
  ])
    expect(named(text)).toBe(text);
});

it('says every sign that draws nothing where nothing needs it', () => {
  for (const [text, said] of [
    ['1\uFE01', '1<FE01>'],
    ['1\uFE0F', '1<FE0F>'],
    ['\u6C34\uFE03\u200D', '\u6C34<FE03><200D>'],
    ['\u{1F642}\uFE05', '\u{1F642}<FE05>'],
    ['\u{1F642}\uFE0F\uFE0F', '\u{1F642}\uFE0F<FE0F>'],
    ['\u{1F642}\u200Dx', '\u{1F642}<200D>x'],
    ['\u034F\u200C', '<34F><200C>'],
    ['\u0645\u200C\u200C', '\u0645\u200C<200C>'],
    ['a\u200Bb\u202Ec\u0007\u{E0061}\u2800\u2028', 'a<200B>b<202E>c<7><E0061><2800><2028>'],
  ] as const)
    expect(named(text)).toBe(said);
  expect(everySignSeen('a\u200B 1\uFE01\u{E0061} \u0007')).toBe('a<U+200B> 1<U+FE01><U+E0061> <U+0007>');
  expect(named('1\uFE01'.repeat(100))).toBe('1<FE01>'.repeat(100));
});
