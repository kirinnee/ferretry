import { describe, it } from 'bun:test';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import should from 'should';
import { renewalWords } from '../../../contract/renewal-words.ts';

const NOW = Date.parse('2026-12-19T20:00:00.000Z');
const at = (offsetMs: number): Instant => instantFromEpochMs(NOW + offsetMs);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('renewalWords', () => {
  it('says nothing when there is nothing to say', () => {
    should(renewalWords(undefined, NOW)).be.undefined();
    should(renewalWords({}, NOW)).be.undefined();
  });

  it('names the next renewal as a distance, in minutes, hours or days; a due one reads as now', () => {
    should(renewalWords({ nextAt: at(12 * MIN) }, NOW)).equal('Next renewal in 12 min.');
    should(renewalWords({ nextAt: at(5 * HOUR) }, NOW)).equal('Next renewal in 5 h.');
    should(renewalWords({ nextAt: at(8 * DAY) }, NOW)).equal('Next renewal in 8 days.');
    should(renewalWords({ nextAt: at(-20_000) }, NOW)).equal('Next renewal now.');
  });

  it('says what the last attempt did, with the next try', () => {
    const next = at(5 * MIN);
    should(renewalWords({ nextAt: next, last: { at: at(-3 * HOUR), result: 'renewed' } }, NOW)).equal(
      'Renewed 3 h ago. Next renewal in 5 min.',
    );
    should(renewalWords({ nextAt: next, last: { at: at(-2 * MIN), result: 'no_change' } }, NOW)).equal(
      'Last renewal changed nothing (2 min ago). Next try in 5 min.',
    );
    should(renewalWords({ nextAt: next, last: { at: at(-2 * MIN), result: 'failed' } }, NOW)).equal(
      'Renewal failed 2 min ago. Ferretry tries again in 5 min.',
    );
    should(renewalWords({ last: { at: at(-2 * MIN), result: 'failed' } }, NOW)).equal('Renewal failed 2 min ago.');
    should(renewalWords({ last: { at: at(-2 * MIN), result: 'renewed' } }, NOW)).equal('Renewed 2 min ago.');
    should(renewalWords({ last: { at: at(-2 * MIN), result: 'no_change' } }, NOW)).equal(
      'Last renewal changed nothing (2 min ago).',
    );
  });

  it('a Claude login due says it needs you to sign in', () => {
    should(renewalWords({ nextAt: at(-MIN), last: { at: at(-MIN), result: 'needs_you' } }, NOW)).equal(
      'Needs you to sign in again before it runs out.',
    );
  });
});
