/** Joining tasks from a paired device: recorded as a move of that device is, and one that only reads and chats starts no ferret by it (docs/board.md § Joining tasks). */
import { describe, expect, test } from 'bun:test';
import {
  type CapabilityGrants,
  decideCapability,
  DEFAULT_CAPABILITY_GRANTS,
  FULL_DEVICE_GRANTS,
  LIMITED_DEVICE_GRANTS,
} from '@ferretry/core-gate/contract';
import type { CapabilityDemand } from '@ferretry/kernel/contract';
import { startAuthorityRefusal } from '../../../daemon/lib/work/start-authority.ts';
import { taskMergeRoutes } from '../../../daemon/routes/task-merge.ts';
import { joinWorld, task } from '../../support/merge.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../work/fixtures.ts';

/** A press on a paired device, judged by the REAL grant rule; its passkey is fresh, so only the grant can say no. */
const press = (taskId: string, body: unknown, device: CapabilityGrants) =>
  ({
    request: {
      ...{ method: 'POST', path: '/x', query: new Map(), headers: new Map() },
      arrival: { kind: 'carried', carrier: 'relay' },
      text: async () => JSON.stringify(body),
    },
    params: new Map([['taskId', taskId]]),
    credential: { tokenClass: 'device' },
    actor: 'device:d1',
    governance: {
      governed: true,
      decide: (demand: CapabilityDemand) =>
        decideCapability(demand, {
          ...{ grants: DEFAULT_CAPABILITY_GRANTS, governed: true, hostLocal: false },
          ...{ stepUp: true, useAsksStepUp: false, device },
        }),
    },
  }) as never;

const joinedAndBack = async (device: CapabilityGrants) => {
  const work = { kind: 'make', stage: 'work', triage: triage(), spec: APPROVED_SPEC } as const;
  const w = joinWorld([task('F8', { work }), task('F2')]);
  const routes = taskMergeRoutes(w.merges);
  const joined = await routes['POST /v1/board/tasks/:taskId/merge'](press('F2', { from: ['F8'], why: 'one' }, device));
  const dropped = w.get('F8').history.findLast(event => event.type === 'dropped')?.actor;
  const back = await routes['POST /v1/board/tasks/:taskId/merge/undo'](press('F8', {}, device));
  return {
    answers: [joined.status, back.status],
    dropped,
    back: w.get('F8').history.findLast(event => event.type === 'staged')?.actor,
    stage: w.get('F8').work.stage,
    starts: await startAuthorityRefusal(w.get('F8'), async () => undefined),
  };
};

describe('joining tasks from a paired device', () => {
  test('one that only reads and chats joins and takes back, under its own name, and starts nobody by it', async () => {
    const limited = { kind: 'owner', via: 'limited-device' };
    const { starts, ...rest } = await joinedAndBack(LIMITED_DEVICE_GRANTS);
    expect(rest).toEqual({ answers: [200, 200], dropped: limited, back: limited, stage: 'work' } as never);
    expect(starts).toContain('a device that may not start ferrets');
  });

  test('one with every grant acts as the owner: the task that stands again may be started, on the yes it had', async () => {
    expect(await joinedAndBack(FULL_DEVICE_GRANTS)).toEqual({
      ...{ answers: [200, 200], dropped: { kind: 'owner' }, back: { kind: 'owner' }, stage: 'work' },
      starts: undefined,
    } as never);
  });
});
