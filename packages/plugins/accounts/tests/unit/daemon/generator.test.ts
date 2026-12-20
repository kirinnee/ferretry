import { describe, it } from 'bun:test';
import should from 'should';
import {
  cryptoRng,
  GeneratorRefused,
  generatePassword,
  meetsRules,
  parsePasswordRules,
  type Rng,
} from '../../../daemon/lib/generator.ts';
import { WORDS } from '../../../daemon/lib/generator-words.ts';

/** W4-1a: the generator is pure; only the injected `Rng` decides a character. */

/** A counter RNG: 0, 1, 2 … modulo the bound it is asked, and a record of every bound. */
function counter(): Rng & { readonly bounds: number[] } {
  let next = 0;
  const bounds: number[] = [];
  return {
    bounds,
    below(bound) {
      bounds.push(bound);
      return next++ % bound;
    },
  };
}

const classes = (value: string) => ({
  lower: /[a-z]/u.test(value),
  upper: /[A-Z]/u.test(value),
  digit: /\d/u.test(value),
  symbol: /[^A-Za-z0-9]/u.test(value),
});

describe('the three styles', () => {
  it('should make 24 characters with every class by default', () => {
    for (let round = 0; round < 40; round += 1) {
      const made = generatePassword({ style: 'random' });
      should(made.length).equal(24);
      should(made.value.length).equal(24);
      should(made.style).equal('random');
      should(made.ruleApplied).be.false();
    }
    const many = Array.from({ length: 300 }, () => generatePassword({ style: 'random' }).value);
    should(new Set(many).size).equal(300);
    for (const value of many) should(classes(value)).eql({ lower: true, upper: true, digit: true, symbol: true });
  });

  it('should make four words from the EFF short list with a separator', () => {
    const made = generatePassword({ style: 'words' });
    const parts = made.value.split('-');
    should(WORDS.length).equal(1296);
    should(parts.length).be.aboveOrEqual(4);
    should(made.style).equal('words');
    const spaced = generatePassword({ style: 'words', separator: ' ', length: 5 }).value;
    should(spaced.split(' ')).have.length(5);
    should(generatePassword({ style: 'words', separator: '' }).value).match(/^[a-z-]+$/u);
  });

  it('should make an 8 digit PIN, and 8 to 12 when asked: never one the masking cannot hide', () => {
    should(generatePassword({ style: 'pin' }).value).match(/^\d{8}$/u);
    should(generatePassword({ style: 'pin', length: 2 }).value).match(/^\d{8}$/u);
    should(generatePassword({ style: 'pin', length: 99 }).value).match(/^\d{12}$/u);
    should(generatePassword({ style: 'random', length: 2 }).length).equal(8);
    should(generatePassword({ style: 'random', length: 500 }).length).equal(64);
  });
});

describe('no modulo bias', () => {
  it('should ask for the exact alphabet size and use the answer as the index, so each character is one answer', () => {
    const rng = counter();
    generatePassword({ style: 'random', length: 64 }, rng);
    const alphabet = 26 + 26 + 10 + 23;
    should(rng.bounds.filter(bound => bound === alphabet).length).be.aboveOrEqual(60);
    // Every answer 0..alphabet-1 maps to a distinct character: walk the whole range through the same alphabet.
    const seen = new Set<string>();
    for (let answer = 0; answer < alphabet; answer += 1) {
      const probe: Rng = { below: bound => (bound === alphabet ? answer : 0) };
      for (const char of generatePassword({ style: 'random', length: 8 }, probe).value) seen.add(char);
    }
    should(seen.size).equal(alphabet);
  });

  it('should make the CSPRNG answer within the bound, including bound 1', () => {
    for (let round = 0; round < 200; round += 1) {
      const answer = cryptoRng.below(7);
      should(answer).be.within(0, 6);
    }
    should(cryptoRng.below(1)).equal(0);
  });

  it('should take the words from the list by index with no remainder', () => {
    const rng = counter();
    generatePassword({ style: 'words' }, rng);
    should(rng.bounds.every(bound => bound === WORDS.length)).be.true();
  });
});

describe('passwordrules', () => {
  it('should read required and allowed classes, lengths and max-consecutive', () => {
    const rules = parsePasswordRules(
      'minlength: 12; maxlength: 20; required: lower; required: upper; required: digit; required: [-().&@?\'#,/"+]; max-consecutive: 2; allowed: ascii-printable;',
    );
    should(rules?.minlength).equal(12);
    should(rules?.maxlength).equal(20);
    should(rules?.maxConsecutive).equal(2);
    should(rules?.required).have.length(4);
    should(rules?.required[3]).equal('-().&@?\'#,/"+');
  });

  it('should read the comma-separated classes of ONE required clause as one set of alternatives', () => {
    const one = parsePasswordRules('required: upper, digit');
    should(one?.required).have.length(1);
    should(meetsRules('abcdefgh', one)).be.false();
    should(meetsRules('abcdefgH', one)).be.true();
    should(meetsRules('abcdefg1', one)).be.true();
    const two = parsePasswordRules('required: upper; required: digit');
    should(two?.required).have.length(2);
    should(meetsRules('abcdefgH', two)).be.false();
    should(meetsRules('abcdefH1', two)).be.true();
  });

  it('should make a password that meets a clause of alternatives (any one class will do)', () => {
    for (let round = 0; round < 40; round += 1) {
      const made = generatePassword({ style: 'random', rules: 'required: upper, digit; allowed: lower, upper, digit' });
      should(/[A-Z0-9]/u.test(made.value)).be.true();
    }
  });

  it('should never make a value shorter than the saved-password floor of 8, however the site limits it', () => {
    for (const style of ['random', 'words', 'pin'] as const) {
      const made = generatePassword({ style, rules: 'minlength: 2; maxlength: 9' });
      should(made.length).be.within(8, 9);
    }
    should(generatePassword({ style: 'pin', maxlength: 8 }).value).match(/^\d{8}$/u);
  });

  it('should refuse more required kinds than the field can hold', () => {
    const nine =
      'required: [a]; required: [b]; required: [c]; required: [d]; required: [e]; required: [f]; required: [g]; required: [h]; required: [i]; maxlength: 8';
    should(() => generatePassword({ style: 'random', rules: nine })).throw(/fewer characters than the kinds/u);
  });

  it('should refuse a site whose field takes fewer than 8 characters, before anything is made', () => {
    for (const style of ['random', 'words', 'pin'] as const)
      should(() => generatePassword({ style, maxlength: 7 })).throw(GeneratorRefused);
    should(() => generatePassword({ style: 'random', rules: 'maxlength: 4' })).throw(/fewer than 8/u);
  });

  it('should skip what it cannot read and say nothing when nothing constrains', () => {
    should(parsePasswordRules('')).be.undefined();
    should(parsePasswordRules('colour: red; required: wibble; maxlength: lots; required: []')).be.undefined();
    should(parsePasswordRules('maxlength: 9; nonsense')?.maxlength).equal(9);
    should(parsePasswordRules('max-consecutive: 0; minlength: 5')?.maxConsecutive).be.undefined();
  });

  it('should make a password that meets required classes, the allowed set and maxlength', () => {
    const text =
      'minlength: 10; maxlength: 14; required: upper; required: digit; allowed: lower, upper, digit; max-consecutive: 2;';
    const rules = parsePasswordRules(text);
    for (let round = 0; round < 60; round += 1) {
      const made = generatePassword({ style: 'random', rules: text });
      should(made.ruleApplied).be.true();
      should(made.length).be.within(10, 14);
      should(meetsRules(made.value, rules)).be.true();
      should(made.value).match(/^[A-Za-z0-9]+$/u);
      should(classes(made.value).upper && classes(made.value).digit).be.true();
    }
  });

  it('should honour a field maxlength alone, and the tighter of it and the rules', () => {
    should(generatePassword({ style: 'random', maxlength: 12 }).length).equal(12);
    should(generatePassword({ style: 'random', maxlength: 12, rules: 'maxlength: 9' }).length).equal(9);
    should(generatePassword({ style: 'random', maxlength: 8, rules: 'maxlength: 30' }).length).equal(8);
    should(generatePassword({ style: 'random', rules: 'minlength: 30' }).length).equal(30);
  });

  it('should use fewer words when the field is short, and a random one when words cannot meet the rules', () => {
    const short = generatePassword({ style: 'words', maxlength: 14 });
    should(short.style).equal('words');
    should(short.length).be.belowOrEqual(14);
    const needsDigit = generatePassword({ style: 'words', rules: 'required: digit' });
    should(needsDigit.style).equal('random');
    should(/\d/u.test(needsDigit.value)).be.true();
    should(() => generatePassword({ style: 'words', maxlength: 5 })).throw(GeneratorRefused);
  });

  it('should refuse a rule set that cannot be met, saying nothing of a value', () => {
    const refused = (work: () => unknown): string => {
      try {
        work();
      } catch (error) {
        should(error).be.instanceOf(GeneratorRefused);
        return (error as Error).message;
      }
      return '';
    };
    should(
      refused(() =>
        generatePassword({ style: 'random', rules: 'required: upper; required: lower; required: digit; maxlength: 2' }),
      ),
    ).match(/fewer than 8/u);
    should(refused(() => generatePassword({ style: 'pin', rules: 'allowed: lower' }))).match(/no digits/u);
    should(
      refused(() => generatePassword({ style: 'random', rules: 'allowed: [a]; max-consecutive: 1; minlength: 3' })),
    ).match(/could not be met/u);
    should(refused(() => generatePassword({ style: 'pin', rules: 'allowed: [1]; max-consecutive: 1' }))).match(/PIN/u);
  });

  it('should keep a run under max-consecutive', () => {
    for (let round = 0; round < 50; round += 1)
      should(/(.)\1\1/u.test(generatePassword({ style: 'pin', rules: 'max-consecutive: 2' }).value)).be.false();
  });

  it('should judge a value against rules', () => {
    const rules = parsePasswordRules('minlength: 4; maxlength: 6; required: digit; allowed: lower; max-consecutive: 2');
    should(meetsRules('ab1c', rules)).be.true();
    should(meetsRules('ab1', rules)).be.false();
    should(meetsRules('abcdefg1', rules)).be.false();
    should(meetsRules('abcd', rules)).be.false();
    should(meetsRules('aaa1b', rules)).be.false();
    should(meetsRules('ab1C', rules)).be.false();
    should(meetsRules('anything', undefined)).be.true();
  });
});
