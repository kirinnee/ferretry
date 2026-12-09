import { describe, test } from 'bun:test';
import should from 'should';
import { DEFAULT_PROJECT_LOOP_SETTINGS } from '../../../contract/index.ts';
import { admit, type AdmitCounts, NO_USAGE } from '../../../daemon/runner/admit.ts';
import { limitsOf, loopFile } from '../../support/runner-fixtures.ts';

const counts = (overrides: Partial<AdmitCounts> = {}): AdmitCounts => ({
  loop: NO_USAGE,
  project: NO_USAGE,
  machine: NO_USAGE,
  startsLastMinute: 0,
  ...overrides,
});
const refusalOf = (result: ReturnType<typeof admit>) => (result.ok ? undefined : result.refusal);

describe('admit', () => {
  test('nothing used: admitted', () => {
    should(admit(limitsOf(loopFile()), counts())).eql({ ok: true });
  });

  test('a project limit tighter than the machine ceiling wins, and says "project"', () => {
    const limits = limitsOf(loopFile(), { concurrentRuns: 1 }, { concurrentRuns: 8 });
    const refusal = refusalOf(admit(limits, counts({ project: { ...NO_USAGE, alive: 1 } })));
    should(refusal?.level).equal('project');
    should(refusal?.field).equal('projectConcurrentRuns');
    should(refusal?.limit).equal(1);
    should(refusal?.text).containEql("this project's limit of 1 runs alive at once");
  });

  test('a machine ceiling tighter than the project names the machine; a tie names the outer level', () => {
    const tighter = refusalOf(
      admit(
        limitsOf(loopFile(), { concurrentRuns: 8 }, { concurrentRuns: 2 }),
        counts({ project: { ...NO_USAGE, alive: 2 } }),
      ),
    );
    should(tighter?.level).equal('machine');
    const tie = refusalOf(
      admit(
        limitsOf(loopFile(), { concurrentRuns: 3 }, { concurrentRuns: 3 }),
        counts({ project: { ...NO_USAGE, alive: 3 } }),
      ),
    );
    should(tie?.level).equal('machine');
  });

  test("a loop's own tighter budget wins", () => {
    const limits = limitsOf(loopFile({ budget: { concurrent: 1 } }), {
      perLoop: { ...DEFAULT_PROJECT_LOOP_SETTINGS.perLoop, concurrent: 4 },
    });
    const refusal = refusalOf(admit(limits, counts({ loop: { ...NO_USAGE, alive: 1 } })));
    should(refusal?.level).equal('loop');
    should(refusal?.text).containEql("this loop's");
  });

  test('every count is checked against its own scope', () => {
    const limits = limitsOf(loopFile(), {}, {});
    const used = (field: 'loop' | 'project' | 'machine', usage: Partial<typeof NO_USAGE>) =>
      refusalOf(admit(limits, counts({ [field]: { ...NO_USAGE, ...usage } })))?.field;
    should(used('loop', { alive: 1 })).equal('loopConcurrent');
    should(used('loop', { dayRuns: 8 })).equal('loopRunsPerDay');
    should(used('project', { alive: 4 })).equal('projectConcurrentRuns');
    should(used('project', { dayRuns: 150 })).equal('projectRunsPerDay');
    should(used('machine', { alive: 8 })).equal('machineConcurrentRuns');
    should(used('machine', { dayRuns: 150 })).equal('machineRunsPerDay');
    should(refusalOf(admit(limits, counts({ startsLastMinute: 2 })))?.field).equal('startsPerMinute');
  });

  test('money: unknown spend counts as the run budget (fail tight), known spend as itself', () => {
    const limits = limitsOf(loopFile(), {}, { usdPerDay: 20 });
    // 6 unknown runs = 6 x $3 = $18, and one more run's $3 would pass $20.
    should(admit(limits, counts({ machine: { ...NO_USAGE, dayUnknown: 5 } }))).eql({ ok: true });
    const refusal = refusalOf(admit(limits, counts({ machine: { ...NO_USAGE, dayUnknown: 6 } })));
    should(refusal?.field).equal('machineUsdPerDay');
    should(refusal?.level).equal('machine');
    // the same dollars known: $12.4 spent + $3 for one more = $15.4 fits
    should(admit(limits, counts({ machine: { ...NO_USAGE, dayUsdKnown: 12.4 } }))).eql({ ok: true });
    should(refusalOf(admit(limits, counts({ machine: { ...NO_USAGE, dayUsdKnown: 17.5 } })))?.field).equal(
      'machineUsdPerDay',
    );
    const loop = refusalOf(admit(limitsOf(loopFile()), counts({ loop: { ...NO_USAGE, dayUnknown: 1 } })));
    should(loop?.field).equal('loopUsdPerDay');
    const project = refusalOf(
      admit(limitsOf(loopFile(), { usdPerDay: 4 }), counts({ project: { ...NO_USAGE, dayUnknown: 1 } })),
    );
    should(project?.field).equal('projectUsdPerDay');
  });
});
