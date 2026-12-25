import { describe, it } from 'bun:test';
import should from 'should';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { CleanUpPasses, type Parent } from '../../../../daemon/lib/end-outside/pass.ts';
import { CleanUpPassService } from '../../../../daemon/lib/end-outside/pass-service.ts';

const T0 = Date.parse('2026-12-25T03:00:00.000Z');
const HOUR = 3_600_000;
const until = (ms: number) => new Date(T0 + ms).toISOString() as never;
const ACTOR = { kind: 'device', deviceId: 'phone' } as const;

function rig() {
  let now = T0;
  const lines: { how: string; draft: AuditDraft }[] = [];
  const timers: { ms: number; run: () => void }[] = [];
  const failing = { now: false, later: false };
  const hooks: { afterNow?: () => void } = {};
  const warnings: string[] = [];
  const parent: Parent = { kind: 'person' };
  const changes: string[] = [];
  const passes = new CleanUpPasses(
    { parentOf: async () => parent, runs: async () => true, othersRunning: async () => 2 },
    { wallMs: () => now, monoMs: () => now },
    ferret => changes.push(ferret),
  );
  const service = new CleanUpPassService({
    passes,
    audit: {
      now: async draft => {
        if (failing.now) throw new Error('log full');
        lines.push({ how: 'now', draft });
        hooks.afterNow?.();
      },
      later: async draft => {
        if (failing.later) throw new Error('log full');
        lines.push({ how: 'later', draft });
      },
    },
    warn: message => void warnings.push(message),
    after: (ms, run) => void timers.push({ ms, run }),
    nowMs: () => now,
  });
  return { service, passes, lines, timers, failing, hooks, warnings, changes, advance: (ms: number) => (now += ms) };
}

describe('pass service: the Security log', () => {
  it('writes "given" BEFORE the pass takes effect, with the moment, the tick and a count of names only', async () => {
    const made = rig();
    const answer = await made.service.give(
      'a1',
      { until: until(HOUR), otherFerrets: true, named: ['w1', 'w2'] },
      ACTOR,
    );
    should(answer.result).equal('given');
    should(made.lines).have.length(1);
    should(made.lines[0]?.how).equal('now');
    should(made.lines[0]?.draft.event).equal('terminals.clean-up.given');
    should(made.lines[0]?.draft.subject).equal('a1');
    should(made.lines[0]?.draft.detail).eql({
      until: until(HOUR),
      otherFerrets: true,
      named: 2,
      namedIds: 'w1, w2',
      part: 1,
      parts: 1,
    });
  });

  it('named ferrets that do not fit one line are ALL in the log: more lines of the same event, none counted or cut', async () => {
    const made = rig();
    const ids = Array.from({ length: 12 }, (_, index) => `ferret-${String(index).padStart(2, '0')}-${'x'.repeat(24)}`);
    await made.service.give('a1', { until: until(HOUR), otherFerrets: true, named: ids }, ACTOR);
    const given = made.lines.filter(line => line.draft.event === 'terminals.clean-up.given');
    should(given.length).be.above(1);
    for (const line of given) should(String(line.draft.detail?.namedIds).length).be.belowOrEqual(160);
    const written = given.flatMap(line => String(line.draft.detail?.namedIds).split(', '));
    should(written).eql(ids);
    should(given.map(line => line.draft.detail?.part)).eql(given.map((_, index) => index + 1));
    should(given.every(line => line.draft.detail?.parts === given.length)).be.true();
    should(given.every(line => line.how === 'now')).be.true();
  });

  it('a line of a long list that cannot be written gives no pass', async () => {
    const made = rig();
    const ids = Array.from({ length: 12 }, (_, index) => `ferret-${String(index).padStart(2, '0')}-${'x'.repeat(24)}`);
    let writes = 0;
    made.hooks.afterNow = () => {
      writes += 1;
      if (writes === 2) made.failing.now = true;
    };
    await made.service.give('a1', { until: until(HOUR), otherFerrets: true, named: ids }, ACTOR).then(
      () => should.fail('', '', 'given', '!='),
      error => should(error.status).equal(503),
    );
    should(made.passes.active('a1')).be.undefined();
  });

  it('a "given" line that was followed by a refusal (changed meanwhile) has its second line, outcome refused', async () => {
    const made = rig();
    // the pass is taken back while the first line is being written: the give is then refused as changed-meanwhile
    made.hooks.afterNow = () => void made.passes.remove('a1');
    const answer = await made.service.give('a1', { until: until(HOUR) }, ACTOR);
    should(answer.result).equal('refused');
    should(made.lines.map(line => [line.how, line.draft.outcome])).eql([
      ['now', 'succeeded'],
      ['later', 'refused'],
    ]);
  });

  it('a "given" line that cannot be written gives NO pass', async () => {
    const made = rig();
    made.failing.now = true;
    await made.service.give('a1', { until: until(HOUR) }, ACTOR).then(
      () => should.fail('', '', 'given', '!='),
      error => should(error.status).equal(503),
    );
    should(made.passes.active('a1')).be.undefined();
  });

  it('a refused pass writes no line (nothing took effect)', async () => {
    const made = rig();
    should((await made.service.give('a1', { until: until(-1) }, ACTOR)).result).equal('refused');
    should(made.lines).eql([]);
  });

  it('taking back is never held up by the log: it takes effect, and a line that cannot be written is only warned', async () => {
    const made = rig();
    await made.service.give('a1', { until: until(HOUR) }, ACTOR);
    made.failing.later = true;
    should(await made.service.takeBack('a1', ACTOR)).eql({ result: 'taken-back' });
    should(made.passes.active('a1')).be.undefined();
    should(made.warnings).have.length(1);
    should(await made.service.takeBack('a1', ACTOR)).eql({ result: 'none' });
  });

  it('a take-back that finds no pass writes no line', async () => {
    const made = rig();
    await made.service.takeBack('a1', ACTOR);
    should(made.lines).eql([]);
  });

  it('makes the lapse visible at its moment: a timer re-reads the pass, which tells the page', async () => {
    const made = rig();
    await made.service.give('a1', { until: until(HOUR) }, ACTOR);
    should(made.timers).have.length(1);
    should(made.timers[0]?.ms).equal(HOUR + 1);
    const before = made.changes.length;
    made.advance(HOUR + 1);
    made.timers[0]?.run();
    should(made.changes.length).equal(before + 1);
    should(made.passes.active('a1')).be.undefined();
  });

  it('shows the pass and how many other ferrets run', async () => {
    const made = rig();
    await made.service.give('a1', { until: until(HOUR) }, ACTOR);
    const view = await made.service.view('a1');
    should(view.othersRunning).equal(2);
    should(view.pass).containEql({ otherFerrets: false, ended: 0 });
  });
});
