import { describe, it } from 'bun:test';
import should from 'should';
import { newestPerCheck, type CiCheckTiming, type CiRun, type CiStatus } from '@ferretry/plugin-pulls/contract';
import {
  decodeCiMemory,
  encodeCiMemory,
  failedNames,
  failsOnBase,
  greenOnBase,
  githubNow,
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
import { at, check, clock } from '../support/ci.ts';
import { session } from './sweep-harness.ts';

const MIN = 60_000;
const SHA = 'a'.repeat(40);

const passed = (name: string, runMs: number, more: Partial<CiCheckTiming> = {}): CiCheckTiming =>
  check(name, 'passed', { runMs, end: at(10 * MIN), ...more });

const samples = (...runs: number[]): readonly Sample[] =>
  runs.map((run, i) => ({ id: `${i}.1`, run, queued: run, ended: i * 1000 }));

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
      check('integration', 'failed', { runMs: 5 * MIN, end: at(10 * MIN), jobId: 8 }),
      check('integration', 'running', { runMs: 5 * MIN, live: true, jobId: 9 }),
      passed('integration', 7 * MIN, { live: true, jobId: 10 }),
      check('integration', 'passed', { runMs: 5 * MIN, jobId: 11 }),
      passed('integration', 7 * MIN, { jobId: 12, end: 'not a time' }),
      passed('lint', 2 * MIN, { runId: 4, attempt: 2 }),
    ];

    // Act
    const history = recordSamples({}, 'o/r', reads);

    // Assert
    should(history['h|o/r|integration']).eql([
      { id: '7.1', run: 10 * MIN, queued: 0, ended: Date.parse(at(10 * MIN)) },
    ]);
    should(history['h|o/r|lint']).eql([{ id: '4.2', run: 2 * MIN, queued: 0, ended: Date.parse(at(10 * MIN)) }]);
  });

  it('should keep the newest samples by when they ENDED, whatever order they were seen in', () => {
    // Arrange: seen newest first, then the oldest of all last
    const ended = (job: number) => passed('integration', job * MIN, { jobId: job, end: at(job * 1000) });
    const seenFirst = recordSamples({}, 'o/r', [ended(MAX_SAMPLES + 5), ended(MAX_SAMPLES + 4), ended(3)]);

    // Act
    const history = recordSamples(
      seenFirst,
      'o/r',
      Array.from({ length: MAX_SAMPLES }, (_, i) => ended(i + 10)),
    );

    // Assert
    const kept = history['h|o/r|integration'] ?? [];
    should(kept).have.length(MAX_SAMPLES);
    should(kept.map(sample => sample.ended)).eql([...kept.map(sample => sample.ended)].sort((a, b) => a - b));
    should(kept.some(sample => sample.id === '3.1')).be.false();
    should(kept.some(sample => sample.id === `${MAX_SAMPLES + 5}.1`)).be.true();
  });
});

describe('a check that waits (by the clock of GitHub only)', () => {
  const history = {
    'h|o/r|integration': samples(10 * MIN, 10 * MIN, 10 * MIN, 12 * MIN, 8 * MIN),
    'h|o/r|build': samples(1_000, 1_000, 1_000, 1_000, 1_000),
    'h|o/r|few': samples(MIN, MIN),
  };
  const waits = (...checks: CiCheckTiming[]) => waitsOf('o/r', 7, SHA, checks, history);
  const running = (name: string, more: Partial<CiCheckTiming> = {}) =>
    check(name, 'running', { start: at(0), createdAt: at(0), ...more });

  it('should call a running check hung at twice its usual time, and not a millisecond before', () => {
    should(waits(running('integration'), clock(20 * MIN - 1))).eql([]);
    should(waits(running('integration'), clock(20 * MIN))).eql([
      { kind: 'hung', check: 'integration', key: `hung|o/r#7|${SHA}|integration`, runMs: 20 * MIN, usualMs: 10 * MIN },
    ]);
  });

  it('should say nothing of a name with more than one run on the head, in any state: a check re-run is not judged', () => {
    should(waits(running('integration', { runs: 2 }), clock(20 * MIN))).eql([]);
    should(waits(running('integration', { runs: 1 }), clock(20 * MIN))).have.length(1);
  });

  it('should never read the daemon clock: the end of a running check is not a time', () => {
    should(waits(running('integration', { live: true, end: at(99 * MIN), runMs: 99 * MIN }), clock(MIN))).eql([]);
  });

  it('should give no verdict when the read holds no time of GitHub, or the check has no start', () => {
    should(waits(running('integration', { createdAt: 'x', start: 'y' }))).eql([]);
    should(waits(check('integration', 'running', { createdAt: at(0) }), clock(99 * MIN))).eql([]);
    should(waitsOf('o/r', 7, SHA, [], history)).eql([]);
  });

  it('should give no verdict for a check GitHub gave no creation time (a queued check run of another CI), and never use the daemon clock for it', () => {
    const bare = (name: string, status: 'queued' | 'running', more: Partial<CiCheckTiming> = {}): CiCheckTiming =>
      Object.fromEntries(
        Object.entries(check(name, status, more)).filter(([key]) => key !== 'createdAt'),
      ) as unknown as CiCheckTiming;
    should(waits(bare('build', 'queued'), clock(99 * MIN))).eql([]);
    should(waits(bare('integration', 'running'), clock(99 * MIN))).eql([]);
    should(waits(bare('integration', 'running', { start: at(0) }), clock(20 * MIN))).have.length(1);
    should(githubNow([bare('build', 'queued')])).be.undefined();
  });

  it('should note a check queued past its usual wait, and only that', () => {
    const slow = check('build', 'queued', { createdAt: at(0) });
    should(waits(slow, clock(20 * MIN))).eql([
      { kind: 'queued', check: 'build', key: `queued|o/r#7|${SHA}|build`, runMs: 20 * MIN, usualMs: 1_000 },
    ]);
    should(waits(slow, clock(500))).eql([]);
  });

  it('should say nothing without enough samples, or for a check that is neither running nor queued', () => {
    should(waits(running('few'), running('new'), clock(99 * MIN))).eql([]);
    should(waits(check('few', 'queued', { createdAt: at(0) }), clock(99 * MIN))).eql([]);
    should(
      waits(
        check('integration', 'failed', { start: at(0) }),
        check('integration', 'skipped', { start: at(0) }),
        check('integration', 'cancelled', { start: at(0) }),
        passed('integration', 99 * MIN, { start: at(0) }),
        clock(99 * MIN),
      ),
    ).eql([]);
  });

  it('should not call a check with a usual time of nothing hung', () => {
    const zero = { 'h|o/r|x': samples(0, 0, 0, 0, 0) };
    should(waitsOf('o/r', 1, SHA, [running('x'), clock(MIN)], zero)).eql([]);
  });
});

describe('the time of GitHub in a read', () => {
  it('should be the newest creation, start or end of a check that is not running, and nothing else', () => {
    should(
      githubNow([check('a', 'queued', { createdAt: at(5) }), check('b', 'passed', { start: at(7), end: at(9) })]),
    ).equal(Date.parse(at(9)));
    should(githubNow([check('a', 'running', { createdAt: at(1), start: at(2), live: true, end: at(99) })])).equal(
      Date.parse(at(2)),
    );
    should(githubNow([check('a', 'running', { createdAt: 'x' })])).be.undefined();
    should(githubNow([])).be.undefined();
  });

  it('should say a base still fails a check only on a complete read that names it failed', () => {
    const read = { kind: 'read', sha: SHA, checks: [check('unit', 'failed'), check('lint', 'passed')] } as const;
    should(failsOnBase(read, 'unit', SHA)).be.true();
    should(failsOnBase(read, 'lint', SHA)).be.false();
    should(failsOnBase(read, 'unit', 'c'.repeat(40))).be.false();
    should(failsOnBase({ kind: 'unknown', why: 'paused' }, 'unit', SHA)).be.false();
  });

  it('should say a base is green for a check only when that check PASSED: failing, running, queued or missing is not green', () => {
    const read = {
      kind: 'read',
      sha: SHA,
      checks: [check('a', 'passed'), check('b', 'failed'), check('c', 'running'), check('d', 'queued')],
    } as const;
    should(['a', 'b', 'c', 'd', 'e'].map(name => greenOnBase(read, name))).eql([true, false, false, false, false]);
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
      'h|o/r|bad': ['', 'a|1', 'b|x|2|3', 'c|-1|2|3', 'd|1||3', 'f|1|2', 'g|1|2|z', 'e|3|4|5'],
      'h|o/r|noRows': 'nope' as unknown as readonly string[],
      other: ['x'],
      'h|o/r|notStrings': [1 as unknown as string],
    });

    // Assert
    should(back.history['h|o/r|x']).eql(samples(1, 2, 3));
    should(back.history['h|o/r|bad']).eql([{ id: 'e', run: 3, queued: 4, ended: 5 }]);
    should(back.history).not.have.property('h|o/r|noRows');
    should(back.history['h|o/r|notStrings']).eql([]);
    should(back.told).have.length(MAX_TOLD);
    should(back.told[MAX_TOLD - 1]).equal(`hung|o/r#${MAX_TOLD + 1}|${SHA}|x`);
    should(decodeCiMemory({}).told).eql([]);
    should(decodeCiMemory({ told: [1 as unknown as string, 'k'] }).told).eql(['k']);
  });
});

describe('the top lead of a line', () => {
  const node = (id: string, parent?: string, more: Partial<WardenSessionView['state']> = {}): WardenSessionView => {
    const base = session({ id, status: 'running', state: more });
    return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
  };
  const fleet = (...views: WardenSessionView[]) => new Map(views.map(each => [each.config.id, each]));

  it('should be the live autonomous ferret with no lead of its own, with the ferret just below it', () => {
    const world = fleet(node('top'), node('mid', 'top'), node('worker', 'mid'));
    should(topLeadOf('worker', world)).eql({ top: 'top', below: 'mid' });
    should(topLeadOf('mid', world)).eql({ top: 'top', below: 'mid' });
  });

  it('should skip a finished lead, and be nobody for a ferret nobody leads', () => {
    const done = fleet(node('top'), { ...node('mid', 'top'), state: { status: 'completed' } }, node('worker', 'mid'));
    should(topLeadOf('worker', done)).eql({ top: 'top', below: 'worker' });
    should(topLeadOf('top', done)).be.undefined();
  });

  it('should stop at a loop in the records', () => {
    const world = fleet(node('a', 'b'), node('b', 'a'));
    should(topLeadOf('a', world)).not.be.undefined();
  });
});

describe('a check name with more than one run on the head is never claimed failed', () => {
  it('should not read a failed check with another run of its name as failing, on a pull request or on a base', () => {
    // Arrange: the earlier Actions job failed, a later external check of the same name passed; Pulls picks one of them.
    const checks = [check('unit', 'failed', { runs: 2 }), check('lint', 'failed', { runs: 1 })];
    const read = { kind: 'read', sha: SHA, checks } as const;

    // Act + Assert
    should([...failedNames(checks)]).eql(['lint']);
    should(failsOnBase(read, 'unit', SHA)).be.false();
    should(failsOnBase(read, 'lint', SHA)).be.true();
  });
});
