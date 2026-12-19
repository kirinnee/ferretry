/**
 * Holistic review probes for PR 3534 at ee7cf2f538. Copy into packages/plugins/board/tests/unit/work/ and run with bun test.
 * Each test asserts the behaviour the brief or docs/board.md asks for; a failing test is the finding.
 */
import { describe, expect, test } from 'bun:test';
import { planLines } from '../../../cli/lib/plan-command.ts';
import { named, rig, stageOf } from '../../support/work-plan-rig.ts';

const DUE = '2026-10-30T10:00:30.000Z';
const CAP3 = { capacity: { defaultProject: { maxRunning: 3 } } };

describe('H1: live round roles (E10) count toward capacity', () => {
  // E-plan E5: "`running` comes from live ferrets with `assignee` plus E10 round runs."
  // E5p: "a make task's live round role count (reviewers + fixer) is its weight (read from loops ...)".
  // F1 is in a round: E10 runs 3 role ferrets on it (worker + 2 reviewers). Its builder (assignee b) has stopped.
  // The project's cap is 3, so the project is FULL: nothing more may start, and F1 itself is not free work.
  test('a task whose round runs 3 live role ferrets fills a cap of 3', async () => {
    const r = rig([named('F1', {}, { assignee: 'b' } as never), named('F2'), named('F3')], CAP3);
    r.set.roles.set('F1', 3); // the round-roles source says 3 ferrets work F1's round right now
    const report = await r.planner.preview();
    expect(report.plan?.assign.map(a => a.card)).toEqual([]);
  });

  test('two tasks whose rounds each run 3 role ferrets fill a cap of 6, whoever is their assignee', async () => {
    const CAP6 = { capacity: { defaultProject: { maxRunning: 6 } } };
    const r = rig(
      [
        named('F1', {}, { assignee: 'a' } as never),
        named('F2', {}, { assignee: 'a' } as never),
        named('F3'),
        named('F4'),
      ],
      CAP6,
    );
    r.set.live.add('a');
    r.set.roles.set('F1', 3);
    r.set.roles.set('F2', 3); // six distinct role ferrets are live (F1's round and F2's round)
    const report = await r.planner.preview();
    expect(report.plan?.assign.map(a => a.card)).toEqual([]);
  });

  test('the daemon wiring reads no round roles although the E10 runner records them', async () => {
    // packages/plugins/board/daemon/index.ts: `roundRoles: () => []` ("No round runner yet")
    // packages/plugins/loops/daemon/lib/round-store.ts: `unendedRoles()` lists every live role ferret per task.
    const index = await Bun.file(new URL('../../../daemon/index.ts', import.meta.url)).text();
    expect(index.includes('roundRoles: () => []')).toBe(false);
  });
});

describe('H2: `fy board plan` shows what the next tick fails', () => {
  // docs/board.md (this PR): "The preview (`GET /v1/board/work/plan`, `fy board plan`) reports what the next tick does:
  // `plan.failed` from the scheduler, plus a dry run of the sweep (the rows it would fail) in `failed`".
  test('an overdue task in spec: the route says the next tick fails it, the CLI says nothing', async () => {
    const r = rig([named('F1', { stage: 'spec', deadline: DUE })]);
    const report = await r.planner.preview();
    expect(report.failed).toEqual(['F1']); // the route's answer: the sweep WILL fail F1
    expect(stageOf(r, 'F1')).toBe('spec');
    const lines = planLines({ ...report, kept: [] } as never);
    expect(lines.join('\n')).toContain('F1');
  });

  test('a spend stall the next tick KEEPS (spend unknown) is shown as kept, not as "would start"', async () => {
    const LIMITED = { capacity: { machine: { usdPerDay: 1 } } };
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work' })], LIMITED, {
      spent: async () => {
        throw new Error('Usage is off');
      },
    });
    const tick = await r.planner.tick(); // what the tick does: keeps F1 stalled ("spend unknown")
    expect(tick.kept).toEqual(['F1']);
    expect(stageOf(r, 'F1')).toBe('stalled');
    const preview = await r.planner.preview(); // what the route and `fy board plan` say the next tick does
    expect(preview.kept).toEqual(['F1']);
    expect(preview.plan?.assign.map(a => a.card)).not.toContain('F1');
  });
});

describe('H3: capacity is unknown when the round roles are', () => {
  test('a throwing source plans nothing: no start, stall or resume, and never a weight of one', async () => {
    const r = rig(
      [named('F1', {}, { assignee: 'a' }), named('F2'), named('F3', { stage: 'stalled', resumeTo: 'work' })],
      CAP3,
      {
        roles: async () => {
          throw new Error('loops is busy');
        },
      },
    );
    r.set.live.add('a');
    const preview = await r.planner.preview();
    expect(preview.plan).toBeNull();
    expect(preview.problem).toContain('round roles unknown');
    const tick = await r.planner.tick();
    expect(tick.plan).toBeNull();
    expect([tick.stalled, tick.resumed]).toEqual([[], []]);
    expect(stageOf(r, 'F3')).toBe('stalled');
    expect(r.warnings).toEqual(Array(2).fill('the planner could not read the round roles: loops is busy'));
  });

  test('a role of a task the board does not show still holds its slot (it is placed by the project the row names)', async () => {
    const r = rig([named('F1'), named('F2')], CAP3);
    r.set.roles.set('F9', 2);
    const preview = await r.planner.preview();
    expect(preview.problem).toBeUndefined();
    expect(preview.plan?.assign.map(a => a.card)).toEqual(['F1']);
    expect(preview.plan?.stalled.map(a => a.card)).toEqual(['F2']);
  });

  test('a task in a round is running whoever holds it: its roles and its assignee are distinct ferrets, and the cap of 3 holds', async () => {
    const r = rig([named('F1', {}, { assignee: 'a' }), named('F2')], CAP3);
    r.set.live.add('a');
    r.set.roles.set('F1', 1);
    expect((await r.planner.preview()).plan?.assign.map(a => a.card)).toEqual(['F2']);
    r.set.roles.set('F1', 2);
    expect((await r.planner.preview()).plan?.assign.map(a => a.card)).toEqual([]);
  });
});

describe('H4: a preview runs the tick’s decisions without writing', () => {
  test('it says which tasks the next tick would stall and which it would resume, and writes none', async () => {
    const r = rig(
      [
        named('F1', { priority: 'high' }),
        named('F2', { stage: 'stalled', resumeTo: 'work' }),
        named('F3'),
        named('F4'),
      ],
      { capacity: { defaultProject: { maxRunning: 2 } } },
    );
    const preview = await r.planner.preview();
    expect(preview.stalled.length + preview.resumed.length).toBeGreaterThan(0);
    expect(r.writes).toEqual([]);
    const tick = await r.planner.tick();
    expect([preview.stalled, preview.resumed, preview.kept]).toEqual([tick.stalled, tick.resumed, tick.kept]);
  });

  test('a stall the tick would find already made, or refuse, is not listed as a change', async () => {
    const r = rig([named('F1', { stage: 'stalled', resumeTo: 'work', triage: undefined }), named('F2')], CAP3);
    expect((await r.planner.preview()).resumed).toEqual([]);
  });
});
