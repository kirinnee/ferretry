import { describe, test } from 'bun:test';
import should from 'should';
import { formatLoopRef, formatRunId, LOOP_REF_SIGIL, parseLoopRef, parseRunId } from '../../../contract/index.ts';

describe('loop and run ids', () => {
  test('a loop is cited ~L12', () => {
    should(LOOP_REF_SIGIL).equal('~');
    should(formatLoopRef('L12')).equal('~L12');
  });

  test('parseLoopRef reads ~L12 and a bare L12, and nothing else', () => {
    should(parseLoopRef('~L12')).eql({ ok: true, value: 'L12' });
    should(parseLoopRef('L12')).eql({ ok: true, value: 'L12' });
    for (const bad of ['', '~', '~L0', '~l12', '~12', '~L012', '~L12a', '~L1234567890', '&L12', '~L12:r7'])
      should(parseLoopRef(bad).ok).equal(false);
  });

  test('a run id L12:r7 round-trips', () => {
    for (const id of ['L1:r1', 'L12:r7', 'L999999999:r123456', 'L12:r7.2', 'L12:r7.999']) {
      const parsed = parseRunId(id);
      should(parsed.ok).equal(true);
      if (parsed.ok) should(formatRunId(parsed.value)).equal(id);
    }
    should(parseRunId('L12:r7')).eql({ ok: true, value: { loop: 'L12', seq: 7, attempt: 1 } });
    should(parseRunId('L12:r7.2')).eql({ ok: true, value: { loop: 'L12', seq: 7, attempt: 2 } });
    should(formatRunId({ loop: 'L12', seq: 7, attempt: 1 })).equal('L12:r7');
    should(formatRunId({ loop: 'L12', seq: 7, attempt: 3 })).equal('L12:r7.3');
  });

  test('a run id refuses every near miss', () => {
    for (const bad of [
      '',
      'L12',
      'L12:r0',
      'L12:r',
      'l12:r7',
      'L012:r7',
      'L12:R7',
      'L12:r07',
      ' L12:r7',
      'L12:r7 ',
      'L12:r7:x',
      'L12:r7.1',
      'L12:r7.0',
      'L12:r7.02',
      'L12:r7.',
      'L12:r7.1000',
      'L12:r7.2.3',
      '~L12:r7',
    ])
      should(parseRunId(bad).ok).equal(false);
  });
});
