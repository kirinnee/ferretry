import { describe, it } from 'bun:test';
import should from 'should';
import { boardTask, laneSet, taskResponse } from '../../unit/cli/fixtures.ts';
import { run } from './harness.ts';

/** What the daemon answers a Work write with: the task under `task`, the route and what triage made. */
const answer = (work: unknown, extra: Record<string, unknown> = {}) => ({
  ...taskResponse(boardTask({ id: 'F7', ...(work === undefined ? {} : { work: work as never }) }), laneSet()),
  made: [],
  ...extra,
});
const wire = (value: ReturnType<typeof answer>) => {
  const { card, ...rest } = value;
  return { ...rest, task: card };
};
const written = (result: { calls: readonly { route: string; init?: unknown }[] }) =>
  (result.calls.at(-1)?.init as { body?: unknown; params?: unknown } | undefined) ?? {};

const TRIAGE_ROUTE = 'POST /v1/board/tasks/:taskId/triage';
const STAGE_ROUTE = 'POST /v1/board/tasks/:taskId/stage';

describe('fy task triage', () => {
  it('should build the whole record from flags: every question yes unless --no says otherwise', async () => {
    const result = await run('task triage', {
      args: ['F7'],
      options: {
        kind: 'make',
        size: 'small',
        risk: 'high',
        tag: ['security'],
        no: ['placeKnown', 'noBlockingUnknowns'],
        'assume-blocking': ['the cache is stale'],
        discovery: ['investigation'],
        'perf-mode': 'felt',
        perf: ['latency', 'cost'],
      },
      answers: { [TRIAGE_ROUTE]: wire(answer({ kind: 'make', stage: 'triage' }, { route: 'discovery' })) },
    });

    should(result.code).equal(0);
    should(written(result).params).eql({ taskId: 'F7' });
    should(written(result).body).eql({
      triage: {
        kind: 'make',
        size: 'small',
        clarity: {
          answers: {
            doneCheckable: true,
            placeKnown: false,
            approachKnown: true,
            inputsReachable: true,
            noBlockingUnknowns: false,
            easyToUndo: true,
          },
          goalUnclear: false,
        },
        assumptions: [{ text: 'the cache is stale', blocking: true }],
        discovery: ['investigation'],
        risk: { level: 'high', tags: ['security'] },
        emergency: false,
        performance: { params: ['latency', 'cost'], mode: 'felt' },
      },
    });
    should(result.out).match(/&F7 triaged — next: discovery/u);
  });

  it('should read the record from a YAML file, with or without the triage key', async () => {
    const record = [
      'kind: act',
      'size: tiny',
      'clarity:',
      '  answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }',
      '  goalUnclear: false',
      'assumptions: []',
      'discovery: null',
      'risk: { level: low, tags: [] }',
      'emergency: true',
    ].join('\n');
    const result = await run('task triage', {
      args: ['F7'],
      options: { file: 't.yaml' },
      files: { 't.yaml': record },
      answers: {
        [TRIAGE_ROUTE]: wire(
          answer({ kind: 'act', stage: 'triage' }, { route: 'mitigate-first', made: [{ id: 'F8' }] }),
        ),
      },
    });

    should(result.code).equal(0);
    should((written(result).body as { triage: { kind: string; emergency: boolean } }).triage).containEql({
      kind: 'act',
      emergency: true,
    });
    should(result.out).match(/next: mitigate-first; made &F8/u);
  });

  it('should refuse a typo in --no, a missing kind and a file that is not a record, sending nothing', async () => {
    const typo = await run('task triage', {
      args: ['F7'],
      options: { kind: 'make', size: 'small', risk: 'low', no: ['placeknown'] },
    });
    const bare = await run('task triage', { args: ['F7'], options: {} });
    const bad = await run('task triage', {
      args: ['F7'],
      options: { file: 'bad.yaml' },
      files: { 'bad.yaml': 'kind: nope' },
    });

    should([typo.code, bare.code, bad.code]).eql([1, 1, 1]);
    should(typo.err).match(/"placeknown" is not a clarity question/u);
    should(bare.err).match(/--kind/u);
    should(bad.err).match(/kind/u);
    should([typo.calls, bare.calls, bad.calls].map(calls => calls.length)).eql([0, 0, 0]);
  });

  it('should print a refusal of the daemon as a sentence with its code, and exit 1', async () => {
    const refused = Object.assign(new Error('&F7 is at spec: triage is written while a task stands at triage'), {
      code: 'invalid',
    });
    const result = await run('task triage', {
      args: ['F7'],
      options: { kind: 'make', size: 'small', risk: 'low' },
      answers: {
        [TRIAGE_ROUTE]: () => {
          throw refused;
        },
      },
    });

    should(result.code).equal(1);
    should(result.err).match(/&F7 is at spec.*\(invalid\)/u);
  });

  it('should print the daemon’s answer with --json, the task under `task`', async () => {
    const result = await run('task triage', {
      args: ['F7'],
      options: { kind: 'make', size: 'small', risk: 'low', json: true },
      answers: { [TRIAGE_ROUTE]: wire(answer({ kind: 'make', stage: 'triage' }, { route: 'spec' })) },
    });

    const printed = JSON.parse(result.out) as Record<string, unknown>;
    should(printed).have.property('task').and.not.have.property('card');
    should(printed.route).equal('spec');
  });
});

describe('fy task stage', () => {
  it('should send the stage and why, and say where the task is now', async () => {
    const result = await run('task stage', {
      args: ['F7', 'spec'],
      options: { reason: 'it is clear' },
      answers: { [STAGE_ROUTE]: wire(answer({ kind: 'make', stage: 'spec' })) },
    });

    should(result.code).equal(0);
    should(written(result)).eql({ params: { taskId: 'F7' }, body: { stage: 'spec', reason: 'it is clear' } });
    should(result.out).match(/&F7 is at spec/u);
  });

  it('should record a clear discovery with --clear and --settle', async () => {
    const result = await run('task stage', {
      args: ['F7', 'discovery'],
      options: { clear: true, settle: ['the queue is the cause'] },
      answers: { [STAGE_ROUTE]: wire(answer({ kind: 'make', stage: 'discovery' })) },
    });

    should(result.code).equal(0);
    should(written(result).body).eql({
      stage: 'discovery',
      discovery: { outcome: { outcome: 'clear' }, settle: ['the queue is the cause'] },
    });
  });

  it('should read what discovery found from a file, and refuse a file and flags together', async () => {
    const file = 'outcome:\n  outcome: fanned-out\n  children: [F8, F9]\n';
    const ok = await run('task stage', {
      args: ['F7', 'discovery'],
      options: { 'discovery-file': 'd.yaml' },
      files: { 'd.yaml': file },
      answers: { [STAGE_ROUTE]: wire(answer({ kind: 'make', stage: 'discovery' })) },
    });
    const both = await run('task stage', {
      args: ['F7', 'discovery'],
      options: { 'discovery-file': 'd.yaml', clear: true },
      files: { 'd.yaml': file },
    });

    should(ok.code).equal(0);
    should((written(ok).body as { discovery: unknown }).discovery).eql({
      outcome: { outcome: 'fanned-out', children: ['F8', 'F9'] },
    });
    should(both.code).equal(1);
    should(both.err).match(/either as --discovery-file or as --clear/u);
  });

  it('should refuse a stage that is not one, and a missing stage, before sending anything', async () => {
    const wrong = await run('task stage', { args: ['F7', 'sideways'] });
    const none = await run('task stage', { args: ['F7'] });

    should([wrong.code, none.code]).eql([1, 1]);
    should(none.err).match(/name the stage/u);
    should([wrong.calls.length, none.calls.length]).eql([0, 0]);
  });
});
