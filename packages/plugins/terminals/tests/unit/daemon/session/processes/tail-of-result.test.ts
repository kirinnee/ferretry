import { describe, it } from 'bun:test';
import should from 'should';
import { RESULT_TEXT_MAX, tailOfResult } from '../../../../../daemon/lib/session/processes/service.ts';

/**
 * CORE-4c-1: a recorded result longer than RESULT_TEXT_MAX keeps its TAIL from a line boundary and DROPS the partial
 * first line, so a cut through a secret never leaves the secret's tail to be shown unmasked.
 */
describe('tailOfResult', () => {
  it('should keep a result that fits whole', () => {
    should(tailOfResult('a\nb')).equal('a\nb');
    const exact = 'x'.repeat(RESULT_TEXT_MAX);
    should(tailOfResult(exact) === exact).be.true();
  });

  it('should drop the partial first line when the cut falls inside a line', () => {
    const tail = `second line\n${'y'.repeat(RESULT_TEXT_MAX - 'second line\n'.length - 1)}\n`;
    const text = `${'x'.repeat(4_000)}cut-through-secret\n${tail}`;
    should(tailOfResult(text) === tail).be.true();
    should(tailOfResult(text).includes('secret')).be.false();
  });

  it('should keep the whole first kept line when the cut falls exactly on a line start', () => {
    const tail = `${'z'.repeat(RESULT_TEXT_MAX - 1)}\n`;
    const text = `${'x'.repeat(100)}\n${tail}`;
    should(tailOfResult(text) === tail).be.true();
  });

  it('should yield nothing when the kept tail holds no line break at all', () => {
    should(tailOfResult('a'.repeat(RESULT_TEXT_MAX + 5))).equal('');
  });
});
