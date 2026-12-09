import { describe, test } from 'bun:test';
import should from 'should';
import { LoopFileSchema } from '../../../contract/index.ts';

/** The plan's §2.3 example, as the YAML parser would hand it over. */
const example = {
  project: 'unfiled',
  title: 'Review rounds for my PRs',
  goal: 'Each PR I open reaches READY',
  card: '&F8400',
  on: { every: '0 9 * * 1-5' },
  tz: 'America/Los_Angeles',
  runtime: 'claude-sonnet',
  brief: 'Review the PR named in the trigger; fix what blocks; report READY or what is left.\n',
  budget: { minutes: 30, runsPerDay: 8, usdPerDay: 5, concurrent: 1 },
  stop: { until: 'card.shipped', maxRuns: 40, haltAfter: 3 },
  report: { card: 'note', ask: 'on-trouble' },
  enabled: false,
};

const ok = (value: unknown) => LoopFileSchema.safeParse(value).success;

describe('LoopFileSchema', () => {
  test('accepts the plan example', () => {
    should(ok(example)).equal(true);
  });

  test('refuses an unknown key at every level', () => {
    should(ok({ ...example, nope: 1 })).equal(false);
    should(ok({ ...example, on: { every: '0 9 * * *', nope: 1 } })).equal(false);
    should(ok({ ...example, budget: { ...example.budget, nope: 1 } })).equal(false);
    should(ok({ ...example, stop: { ...example.stop, nope: 1 } })).equal(false);
    should(ok({ ...example, report: { ...example.report, nope: 1 } })).equal(false);
  });

  test('needs a project, a title, a goal, a runtime and a brief; the rest has defaults', () => {
    const { card: _c, on: _o, tz: _t, budget: _b, stop: _s, report: _r, enabled: _e, ...minimal } = example;
    const parsed = LoopFileSchema.safeParse(minimal);
    should(parsed.success).equal(true);
    if (parsed.success) {
      should(parsed.data.enabled).equal(false);
      should(parsed.data.on).eql({ manual: true });
    }
    for (const key of ['project', 'title', 'goal', 'runtime', 'brief'] as const) {
      const { [key]: _gone, ...without } = minimal;
      should(ok(without)).equal(false);
    }
  });

  test('on takes exactly one trigger', () => {
    should(ok({ ...example, on: { event: 'pr.opened', filter: { repo: 'ferretry' } } })).equal(true);
    should(ok({ ...example, on: { after: '10m' } })).equal(true);
    should(ok({ ...example, on: { after: '0m' } })).equal(true);
    should(ok({ ...example, on: { manual: true } })).equal(true);
    should(ok({ ...example, on: {} })).equal(false);
    should(ok({ ...example, on: { every: '0 9 * * *', after: '10m' } })).equal(false);
    should(ok({ ...example, on: { filter: {} } })).equal(false);
    should(ok({ ...example, on: { manual: false } })).equal(false);
  });

  test('refuses a bad cron, zone, duration, card or stop rule', () => {
    should(ok({ ...example, on: { every: '0 9 * *' } })).equal(false);
    should(ok({ ...example, on: { every: 'every day' } })).equal(false);
    should(ok({ ...example, on: { after: '10' } })).equal(false);
    should(ok({ ...example, on: { after: '-1m' } })).equal(false);
    should(ok({ ...example, tz: 'Mars/Olympus' })).equal(false);
    should(ok({ ...example, card: 'F8400' })).equal(false);
    should(ok({ ...example, stop: { until: 'card.nowhere' } })).equal(false);
    should(ok({ ...example, stop: { maxRuns: 0 } })).equal(false);
    should(ok({ ...example, budget: { minutes: 0 } })).equal(false);
    should(ok({ ...example, budget: { usdPerRun: 2.5 } })).equal(true);
    should(ok({ ...example, budget: { usdPerRun: 0 } })).equal(false);
    should(ok({ ...example, report: { ask: 'sometimes' } })).equal(false);
  });

  test('stop.until takes a card category, an outcome or a date', () => {
    for (const until of ['card.review', 'card.shipped', 'card.closed', 'outcome.done', '2026-12-31T00:00:00-08:00'])
      should(ok({ ...example, stop: { until } })).equal(true);
  });

  test('a project is the board project id or unfiled', () => {
    should(ok({ ...example, project: '0b6f3f3e-1c0e-4c1e-9a3c-2f6a2a8d9e11' })).equal(true);
    should(ok({ ...example, project: 'ferretry' })).equal(false);
    should(ok({ ...example, project: '' })).equal(false);
  });

  test('budget and stop are optional and only tighten (no budget is a valid loop)', () => {
    const parsed = LoopFileSchema.safeParse({ ...example, budget: undefined, stop: undefined });
    should(parsed.success).equal(true);
    if (parsed.success) should(parsed.data.budget).eql({});
  });

  test('a brief is bounded', () => {
    should(ok({ ...example, brief: 'x'.repeat(16 * 1024 + 1) })).equal(false);
  });
});
