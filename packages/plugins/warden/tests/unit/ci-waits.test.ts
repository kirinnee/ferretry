import { describe, it } from 'bun:test';
import should from 'should';
import { newestPerCheck, type CiCheckTiming, type CiRun, type CiStatus } from '@ferretry/plugin-pulls/contract';
import {
  decodeCiMemory,
  encodeCiMemory,
  failedNames,
  MAX_SAMPLES,
  MAX_TOLD,
  MIN_SAMPLES,
  recordSamples,
  topLeadOf,
  usualOf,
  waitsOf,
  widelyFailing,
  type Sample,
} from '../../daemon/lib/ci-waits.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { check } from '../support/ci.ts';
import { session } from './sweep-harness.ts';

const MIN = 60_000;
const SHA = 'a'.repeat(40);

const passed = (name: string, runMs: number, more: Partial<CiCheckTiming> = {}): CiCheckTiming =>
  check(name, 'passed', { runMs, end: '2026-12-21T00:10:00.000Z', ...more });

const samples = (...runs: number[]): readonly Sample[] => runs.map((run, i) => ({ id: `${i}.1`, run, queued: run }));

describe('the usual time of a check', () => {
  it('should be the median of at least five past runs, and no verdict below that', () => {
    should(usualOf(samples(1, 2, 3, 4), 'run')).be.undefined();
    should(usualOf(undefined, 'run')).be.undefined();
    should(MIN_SAMPLES).equal(5);
    should(usualOf(samples(9, 1, 5, 3, 7), 'run')).equal(5);
    should(usualOf(samples(1, 2, 3, 4, 5, 6), 'queued')).equal(3);
  });

  it('should learn only from a check that passed and has ended, once per run and attempt', () => {
    // Arrange
    const reads = [
      passed('integration', 10 * MIN, { jobId: 7 }),
      passed('integration', 99 * MIN, { jobId: 7 }),
      check('integration', 'failed', { runMs: 5 * MIN, end: '2026-12-21T00:10:00.000Z', jobId: 8 }),
      check('integration', 'running', { runMs: 5 * MIN, live: true, jobId: 9 }),
      passed('integration', 7 * MIN, { live: true, jobId: 10 }),
      check('integration', 'passed', { runMs: 5 * MIN, jobId: 11 }),
      passed('lint', 2 * MIN, { runId: 4, attempt: 2 }),
    ];

    // Act
    const history = recordSamples({}, 'o/r', reads);

    // Assert
    should(history['h|o/r|integration']).eql([{ id: '7.1', run: 10 * MIN, queued: 0 }]);
    should(history['h|o/r|lint']).eql([{ id: '4.2', run: 2 * MIN, queued: 0 }]);
  });

  it('should keep only the newest samples of a check', () => {
    const many = Array.from({ length: MAX_SAMPLES + 3 }, (_, i) => passed('integration', i * MIN, { jobId: i }));
    const history = recordSamples({}, 'o/r', many);
    should(history['h|o/r|integration']).have.length(MAX_SAMPLES);
    should(history['h|o/r|integration']?.[MAX_SAMPLES - 1]?.id).equal(`${MAX_SAMPLES + 2}.1`);
  });
});

describe('a check that waits', () => {
  const history = {
    'h|o/r|integration': samples(10 * MIN, 10 * MIN, 10 * MIN, 12 * MIN, 8 * MIN),
    'h|o/r|build': samples(1_000, 1_000, 1_000, 1_000, 1_000),
    'h|o/r|few': samples(MIN, MIN),
  };
  const waits = (...checks: CiCheckTiming[]) => waitsOf('o/r', 7, SHA, checks, history);

  it('should call a running check hung at twice its usual time, and not a minute before', () => {
    should(waits(check('integration', 'running', { runMs: 20 * MIN - 1 }))).eql([]);
    should(waits(check('integration', 'running', { runMs: 20 * MIN }))).eql([
      { kind: 'hung', check: 'integration', key: `hung|o/r#7|${SHA}|integration`, runMs: 20 * MIN, usualMs: 10 * MIN },
    ]);
  });

  it('should note a check queued past its usual wait, and only that', () => {
    const slow = check('build', 'queued', { queuedMs: 20 * MIN });
    should(waits(slow)).eql([
      { kind: 'queued', check: 'build', key: `queued|o/r#7|${SHA}|build`, runMs: 20 * MIN, usualMs: 1_000 },
    ]);
    should(waits(check('build', 'queued', { queuedMs: 500 }))).eql([]);
  });

  it('should say nothing without enough samples, or for a check that is neither running nor queued', () => {
    should(waits(check('few', 'running', { runMs: 99 * MIN }), check('new', 'running', { runMs: 99 * MIN }))).eql([]);
    should(waits(check('few', 'queued', { queuedMs: 99 * MIN }))).eql([]);
    should(
      waits(
        check('integration', 'failed', { runMs: 99 * MIN }),
        check('integration', 'skipped', { runMs: 99 * MIN }),
        check('integration', 'cancelled', { runMs: 99 * MIN }),
        passed('integration', 99 * MIN),
      ),
    ).eql([]);
  });

  it('should not call a check with a usual time of nothing hung', () => {
    const zero = { 'h|o/r|x': samples(0, 0, 0, 0, 0) };
    should(waitsOf('o/r', 1, SHA, [check('x', 'running', { runMs: 1 })], zero)).eql([]);
  });
});

describe('what the Warden reads of a head (a PR with a skipped copy of a green check reads as green)', () => {
  const run = (id: number, status: CiStatus, more: Partial<CiRun> = {}): CiRun => ({
    id,
    name: 'CI',
    status,
    trigger: 'pull_request',
    attempt: 1,
    headSha: SHA,
    createdAt: '2026-12-21T00:00:00.000Z',
    queuedMs: 0,
    wallMs: 0,
    jobs: [],
    ...more,
  });
  const job = (id: number, name: string, status: CiStatus) => ({
    id,
    name,
    status,
    queuedMs: 0,
    steps: [],
    start: '2026-12-21T00:00:10.000Z',
    end: '2026-12-21T00:05:00.000Z',
  });

  it('should read the green job, ignoring a newer skipped or cancelled copy of it, and so never call it failed', () => {
    // Arrange
    const runs = [
      run(1, 'passed', { jobs: [job(11, 'integration', 'passed')] }),
      run(2, 'skipped', { createdAt: '2026-12-21T01:00:00.000Z', jobs: [job(21, 'integration', 'skipped')] }),
      run(3, 'cancelled', { createdAt: '2026-12-21T02:00:00.000Z', jobs: [job(31, 'integration', 'cancelled')] }),
    ];

    // Act
    const checks = newestPerCheck(runs, Date.parse('2026-12-21T03:00:00.000Z'));

    // Assert
    should(checks.map(each => [each.name, each.status])).eql([['integration', 'passed']]);
    should([...failedNames(checks)]).eql([]);
  });

  it('should not count a skipped or cancelled check as a failure, even when it is all there is', () => {
    const checks = [check('a', 'skipped'), check('b', 'cancelled'), check('c', 'failed'), check('d', 'running')];
    should([...failedNames(checks)]).eql(['c']);
  });
});

describe('a check that fails widely', () => {
  it('should be named once three pull requests fail it, and not before', () => {
    const fail = (...names: string[]) => new Set(names);
    should(widelyFailing([fail('a'), fail('a'), fail('b')])).eql([]);
    should(widelyFailing([fail('a', 'b'), fail('a'), fail('a', 'b'), fail('b')])).eql(['a', 'b']);
  });
});

describe('the memory', () => {
  it('should round-trip, drop what does not read, and keep only the newest told episodes', () => {
    // Arrange
    const told = Array.from({ length: MAX_TOLD + 2 }, (_, i) => `hung|o/r#${i}|${SHA}|x`);
    const stored = encodeCiMemory({ history: { 'h|o/r|x': samples(1, 2, 3) }, told });

    // Act
    const back = decodeCiMemory({
      ...stored,
      'h|o/r|bad': ['', 'a|1', 'b|x|2', 'c|-1|2', 'd|1|', 'e|3|4'],
      'h|o/r|noRows': 'nope' as unknown as readonly string[],
      other: ['x'],
      'h|o/r|notStrings': [1 as unknown as string],
    });

    // Assert
    should(back.history['h|o/r|x']).eql(samples(1, 2, 3));
    should(back.history['h|o/r|bad']).eql([{ id: 'e', run: 3, queued: 4 }]);
    should(back.history).not.have.property('h|o/r|noRows');
    should(back.history['h|o/r|notStrings']).eql([]);
    should(back.told).have.length(MAX_TOLD);
    should(back.told[MAX_TOLD - 1]).equal(`hung|o/r#${MAX_TOLD + 1}|${SHA}|x`);
    should(decodeCiMemory({}).told).eql([]);
    should(decodeCiMemory({ told: [1 as unknown as string, 'k'] }).told).eql(['k']);
  });
});

describe('the top lead of a line', () => {
  const at = (id: string, parent?: string, more: Partial<WardenSessionView['state']> = {}): WardenSessionView => {
    const base = session({ id, status: 'running', state: more });
    return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
  };
  const fleet = (...views: WardenSessionView[]) => new Map(views.map(each => [each.config.id, each]));

  it('should be the live autonomous ferret with no lead of its own, with the ferret just below it', () => {
    const world = fleet(at('top'), at('mid', 'top'), at('worker', 'mid'));
    should(topLeadOf('worker', world)).eql({ top: 'top', below: 'mid' });
    should(topLeadOf('mid', world)).eql({ top: 'top', below: 'mid' });
  });

  it('should skip a finished lead, and be nobody for a ferret nobody leads', () => {
    const done = fleet(at('top'), { ...at('mid', 'top'), state: { status: 'completed' } }, at('worker', 'mid'));
    should(topLeadOf('worker', done)).eql({ top: 'top', below: 'worker' });
    should(topLeadOf('top', done)).be.undefined();
  });

  it('should stop at a loop in the records', () => {
    const world = fleet(at('a', 'b'), at('b', 'a'));
    should(topLeadOf('a', world)).not.be.undefined();
  });
});
