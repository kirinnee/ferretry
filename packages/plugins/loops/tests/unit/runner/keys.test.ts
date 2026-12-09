import { describe, test } from 'bun:test';
import should from 'should';
import {
  eventMatches,
  manualKey,
  parseWait,
  retryRunId,
  sourceEventOf,
  type LoopEvent,
} from '../../../daemon/runner/keys.ts';

const event: LoopEvent = {
  source: 'pulls',
  eventId: 'e9',
  name: 'pr.opened',
  entity: 'pr:2871',
  facts: { repo: 'ferretry', draft: false, n: 2871 },
};

describe('keys', () => {
  test('a wait is a number and a unit', () => {
    should(parseWait('0m')).eql({ ok: true, value: 0 });
    should(parseWait('30s')).eql({ ok: true, value: 30_000 });
    should(parseWait('10m')).eql({ ok: true, value: 600_000 });
    should(parseWait('2h')).eql({ ok: true, value: 7_200_000 });
    should(parseWait('1d')).eql({ ok: true, value: 86_400_000 });
    for (const bad of ['', '10', 'm', '-1m', '1w', '01m']) should(parseWait(bad).ok).equal(false);
  });

  test('a manual key and a source event are named', () => {
    should(manualKey('req-1')).equal('manual:req-1');
    should(manualKey('x'.repeat(300))).have.length('manual:'.length + 128);
    should(sourceEventOf(event)).equal('pulls:e9');
  });

  test('an event matches its name and every filter fact', () => {
    should(eventMatches({ event: 'pr.opened' }, event)).equal(true);
    should(eventMatches({ event: 'pr.opened', filter: { repo: 'ferretry', draft: false } }, event)).equal(true);
    should(eventMatches({ event: 'pr.opened', filter: { repo: 'other' } }, event)).equal(false);
    should(eventMatches({ event: 'pr.opened', filter: { missing: 1 } }, event)).equal(false);
    should(eventMatches({ event: 'ci.failed' }, event)).equal(false);
    should(eventMatches({ every: '0 9 * * *' }, event)).equal(false);
    should(eventMatches({ after: '10m' }, event)).equal(false);
    should(eventMatches({ manual: true }, event)).equal(false);
  });

  test('a retry is the same sequence, the next attempt', () => {
    should(retryRunId('L12:r7')).equal('L12:r7.2');
    should(retryRunId('L12:r7.2')).equal('L12:r7.3');
    should(retryRunId('nope')).equal(undefined);
  });
});
