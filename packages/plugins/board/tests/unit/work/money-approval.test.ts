import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { workRoutes, type WorkSubsystem } from '../../../daemon/routes/work.ts';
import { loopMoneyApprovalSubject } from '../../../contract/rounds-stops.ts';

const shown = { task: { id: 'F12' }, version: 3, money: { requestedUsd: 25, settingUsd: 3 } };
const call = (body: unknown, token = 'device', claim?: CallContext['claimFreshStepUp']): CallContext =>
  ({
    actor: token === 'ferret' ? 'ferret:invented' : token === 'device' ? 'device:phone' : 'admin-cli',
    credential:
      token === 'ferret' ? { tokenClass: token, ferret: 'invented' } : { tokenClass: token, deviceId: 'phone' },
    governance: { governed: token === 'device', decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: claim,
    request: {
      text: async () => JSON.stringify(body),
      headers: new Map(),
      query: new Map(),
      method: 'POST',
      path: '/x',
    },
    params: new Map([['taskId', 'F12']]),
  }) as unknown as CallContext;
const world = () => {
  const writes: unknown[][] = [];
  const subsystem = {
    specState: async () => shown,
    approve: async (...args: unknown[]) => {
      writes.push(args);
      return { card: { id: 'F12' }, made: [] };
    },
  } as unknown as WorkSubsystem;
  return { writes, approve: workRoutes(subsystem)['POST /v1/board/tasks/:taskId/spec/approve'] };
};

describe('spec money approval uses the same fresh proof', () => {
  test('a plain admin approval approves the spec without a trusted amount proof', async () => {
    const w = world();
    expect((await w.approve(call({ version: 3 }, 'admin'))).status).toBe(200);
    expect(w.writes[0]?.[4]).toBeUndefined();
  });
  test('an admin token or a ferret cannot lift the setting', async () => {
    const w = world();
    for (const token of ['admin', 'ferret'])
      await expect(w.approve(call({ version: 3, maxUsd: 25 }, token, () => true))).rejects.toMatchObject({
        status: 403,
      });
    expect(w.writes).toEqual([]);
  });
  test('a cancelled or missing proof writes nothing', async () => {
    const w = world();
    expect((await w.approve(call({ version: 3, maxUsd: 25 }, 'device', () => false))).status).toBe(403);
    expect(w.writes).toEqual([]);
  });
  test('a proof for another version or amount does not approve', async () => {
    const w = world();
    for (const changed of [
      { version: 4, maxUsd: 25 },
      { version: 3, maxUsd: 250 },
    ])
      await expect(w.approve(call(changed, 'device', () => true))).rejects.toMatchObject({ status: 409 });
    const response = await w.approve(
      call(
        { version: 3, maxUsd: 25 },
        'device',
        (_act?: string, subject?: string) => subject === loopMoneyApprovalSubject('F12', 3, 250),
      ),
    );
    expect(response.status).toBe(403);
    expect(w.writes).toEqual([]);
  });
  test('a single proof spent by two presses approves once and carries the exact version and amount', async () => {
    const w = world();
    let used = false;
    const claim: NonNullable<CallContext['claimFreshStepUp']> = (act?: string, subject?: string) => {
      if (used || act !== 'approve-loop-money' || subject !== loopMoneyApprovalSubject('F12', 3, 25)) return false;
      used = true;
      return true;
    };
    const replies = await Promise.all([
      w.approve(call({ version: 3, maxUsd: 25 }, 'device', claim)),
      w.approve(call({ version: 3, maxUsd: 25 }, 'device', claim)),
    ]);
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 403]);
    expect(w.writes).toHaveLength(1);
    expect(w.writes[0]?.[4]).toEqual({ version: 3, usd: 25 });
  });
});

test('D3: pairing does not replace the fleet.configure grant', async () => {
  const w = world();
  const device = call({ version: 3, maxUsd: 25 }, 'device', () => true);
  await expect(
    w.approve({
      ...device,
      governance: { governed: true, decide: () => ({ allowed: false, refusal: 'not-granted' }) },
    } as CallContext),
  ).rejects.toMatchObject({ status: 403 });
  expect(w.writes).toEqual([]);
});
