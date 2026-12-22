import { describe, it } from 'bun:test';
import should from 'should';
import { selfWatchFinding } from '../../daemon/lib/self-watch-finding.ts';

describe('the doctor row for Warden watching its own sweep', () => {
  it('should give no row before the sweep loop is armed', () => {
    should(selfWatchFinding({ armed: false, state: 'ok' })).be.undefined();
  });

  it('should be ok for a sweep that runs', () => {
    should(selfWatchFinding({ armed: true, state: 'ok' })?.state).equal('ok');
  });

  for (const state of ['quiet', 'silent', 'failing'] as const) {
    it(`should fail for ${state}, with the sentence and the fix`, () => {
      const row = selfWatchFinding({ armed: true, state, sentence: 'A plain sentence.' });
      should(row).eql({ state: 'fail', detail: 'A plain sentence.', fix: 'restart the daemon if it stays' });
    });
  }

  it('should say something plain for a failing state that carried no sentence', () => {
    should(selfWatchFinding({ armed: true, state: 'silent' })?.detail).match(/not running as it should/u);
  });

  it('should only warn for a daemon that is late', () => {
    const row = selfWatchFinding({ armed: true, state: 'overloaded', sentence: 'Late.' });
    should(row?.state).equal('warn');
    should(row?.fix).match(/restart it if it stays/u);
  });
});
