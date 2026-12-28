/**
 * What a step of the runner answers when it stands still on purpose (`step-outcome.ts`): a wait names its reason, work and ends answer
 * nothing. One row per reason the runner has, and one for a step that is not a wait.
 */
import { describe, expect, test } from 'bun:test';
import { rig } from '../support/rounds-rig.ts';

const stepOf = async (r: Awaited<ReturnType<typeof rig>>) => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  return await r.runner.step(run);
};

describe('a step says why it waits', () => {
  test('the lead is not known yet (records still loading): lead-unknown', async () => {
    const r = await rig(undefined, fakes => {
      fakes.leads.clear();
      fakes.rosterComplete = false;
    });
    expect(await stepOf(r)).toEqual({ kind: 'waits', reason: 'lead-unknown' });
  });

  test('a shut gate: gate-shut, and the same step later (gate open) is no wait', async () => {
    const r = await rig(undefined, fakes => {
      fakes.gateRefusal = 'a halt is on';
    });
    expect(await stepOf(r)).toBeUndefined(); // the round opens
    expect(await stepOf(r)).toEqual({ kind: 'waits', reason: 'gate-shut' }); // the builder cannot start
    r.fakes.gateRefusal = undefined;
    expect(await stepOf(r)).toBeUndefined();
  });

  test('the machine is full: machine-full; the project is full: project-full', async () => {
    const machine = await rig(undefined, fakes => {
      fakes.ceiling = { machine: 0, project: 4 };
    });
    await stepOf(machine);
    expect(await stepOf(machine)).toEqual({ kind: 'waits', reason: 'machine-full' });
    const project = await rig(undefined, fakes => {
      fakes.ceiling = { machine: 8, project: 0 };
    });
    await stepOf(project);
    expect(await stepOf(project)).toEqual({ kind: 'waits', reason: 'project-full' });
  });

  test('a start the fleet refuses: start-refused', async () => {
    const r = await rig(undefined, fakes => {
      fakes.startRefusal = 'no such runtime';
    });
    await stepOf(r);
    expect(await stepOf(r)).toEqual({ kind: 'waits', reason: 'start-refused' });
  });

  test('a step that did its work says nothing', async () => {
    const r = await rig();
    expect(await stepOf(r)).toBeUndefined(); // opens the round
    expect(await stepOf(r)).toBeUndefined(); // starts the builder
  });
});
