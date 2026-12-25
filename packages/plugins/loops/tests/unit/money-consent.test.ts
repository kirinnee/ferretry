import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { STEP_UP_SUBJECTS } from '@ferretry/core-gate/contract';
import { moneyRoutes } from '../../daemon/money-routes.ts';
import { moneyConsentSubject, type MoneySnapshot } from '../../contract/money.ts';

const consent = { generation: 1, version: 3, amountUsd: 25 };
const snapshot: MoneySnapshot = { task: 'F12', ...consent, settingUsd: 3, sentence: 'Stopped at $3.12 of $3.00.' };
type Claim = NonNullable<CallContext['claimFreshStepUp']>;
const context = (body: unknown, tokenClass = 'device', claim?: Claim): CallContext =>
  ({
    actor: tokenClass === 'ferret' ? 'ferret:invented' : tokenClass === 'device' ? 'device:phone' : 'owner-tools',
    credential: tokenClass === 'ferret' ? { tokenClass, ferret: 'invented' } : { tokenClass, deviceId: 'phone' },
    governance: { governed: tokenClass === 'device', decide: () => ({ allowed: true, refusal: 'granted' }) },
    claimFreshStepUp: claim,
    request: {
      text: async () => JSON.stringify(body),
      headers: new Map(),
      query: new Map(),
      method: 'POST',
      path: '/x',
    },
    params: new Map([['task', 'F12']]),
  }) as unknown as CallContext;

function world(shown = snapshot, names: Readonly<Record<string, string>> = {}) {
  const writes: string[] = [];
  const routes = moneyRoutes({
    snapshot: async () => shown,
    allow: async () => {
      writes.push('allow');
    },
    detach: async () => {
      writes.push('detach');
    },
    label: async (ferret: string) => names[ferret],
  });
  return {
    writes,
    allow: routes['POST /v1/rounds/:task/money/allow'],
    detach: routes['POST /v1/rounds/:task/money/detach'],
  };
}

describe('z5: the passkey subjects the money routes build fit the gate for any board task', () => {
  test.each(['F12', 'B12', 'I3', 'C7'])("%s: allow and detach subjects pass the gate's own pattern", task => {
    const c = { generation: 1, version: 3, amountUsd: 25 };
    expect(STEP_UP_SUBJECTS['extend-loop-money'].safeParse(moneyConsentSubject(task, c)).success).toBe(true);
    expect(
      STEP_UP_SUBJECTS['detach-loop-ferret'].safeParse(`${moneyConsentSubject(task, c)}:ferret:invented`).success,
    ).toBe(true);
  });
  test('an id that is no board task is refused by the same pattern', () => {
    const c = { generation: 1, version: 3, amountUsd: 25 };
    expect(STEP_UP_SUBJECTS['extend-loop-money'].safeParse(moneyConsentSubject('X12', c)).success).toBe(false);
  });
});

describe('only the paired person can end a money hold', () => {
  test('admin tokens and ferret sessions cannot allow or detach, even with a claimed proof', async () => {
    for (const token of ['admin', 'ferret']) {
      const w = world();
      for (const action of [w.allow, w.detach])
        await expect(
          action(context({ ...consent, ...(action === w.detach ? { ferret: 'invented' } : {}) }, token, () => true)),
        ).rejects.toMatchObject({ status: 403 });
      expect(w.writes).toEqual([]);
    }
  });
  test('no fresh proof (including a locked device) approves nothing', async () => {
    const w = world();
    for (const claim of [undefined, () => false]) {
      await expect(w.allow(context(consent, 'device', claim))).rejects.toMatchObject({
        code: 'grant_step_up_required',
      });
      await expect(w.detach(context({ ...consent, ferret: 'invented' }, 'device', claim))).rejects.toMatchObject({
        code: 'grant_step_up_required',
      });
    }
    expect(w.writes).toEqual([]);
  });
  test('a changed version, amount or generation is refused before consuming a proof', async () => {
    const w = world();
    let claims = 0;
    for (const changed of [{ version: 4 }, { amountUsd: 250 }, { generation: 2 }])
      await expect(
        w.allow(
          context({ ...consent, ...changed }, 'device', () => {
            claims += 1;
            return true;
          }),
        ),
      ).rejects.toMatchObject({ status: 409 });
    expect(claims).toBe(0);
    expect(w.writes).toEqual([]);
  });
  test('proof for another amount or act is refused', async () => {
    const w = world();
    const other = moneyConsentSubject('F12', { ...consent, amountUsd: 250 });
    await expect(
      w.allow(context(consent, 'device', (_act?: string, subject?: string) => subject === other)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      w.detach(context({ ...consent, ferret: 'invented' }, 'device', (act?: string) => act === 'extend-loop-money')),
    ).rejects.toMatchObject({ status: 403 });
    expect(w.writes).toEqual([]);
  });
  test('two presses sharing one fresh proof allow exactly once', async () => {
    const w = world();
    let used = false;
    const claim: Claim = (act?: string, subject?: string) => {
      if (used || act !== 'extend-loop-money' || subject !== moneyConsentSubject('F12', consent)) return false;
      used = true;
      return true;
    };
    const answers = await Promise.allSettled([
      w.allow(context(consent, 'device', claim)),
      w.allow(context(consent, 'device', claim)),
    ]);
    expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(1);
    expect(w.writes).toEqual(['allow']);
  });
  test('at the setting the paired device allows without a new prompt; detach still needs its own proof', async () => {
    const small = { ...consent, amountUsd: 3 };
    const w = world({ ...snapshot, ...small });
    expect((await w.allow(context(small))).status).toBe(200);
    await expect(w.detach(context({ ...small, ferret: 'invented' }))).rejects.toMatchObject({ status: 403 });
    const detached = await w.detach(
      context(
        { ...small, ferret: 'invented' },
        'device',
        (act?: string, subject?: string) =>
          act === 'detach-loop-ferret' && subject === `${moneyConsentSubject('F12', small)}:ferret:invented`,
      ),
    );
    expect(detached.status).toBe(200);
    expect(w.writes).toEqual(['allow', 'detach']);
  });
  test('a request cannot submit its own proof', async () => {
    const w = world();
    await expect(w.allow(context({ ...consent, proof: true }))).rejects.toMatchObject({ status: 400 });
    expect(w.writes).toEqual([]);
  });

  test('f: every passkey sentence names the task and the exact amount, and the ferret by its call name (else its id in backticks)', async () => {
    const summaryOf = async (run: () => Promise<unknown>): Promise<string> => {
      try {
        await run();
      } catch (caught) {
        return String(((caught as { extra?: { demand?: { summary?: string } } }).extra?.demand ?? {}).summary);
      }
      throw new Error('a passkey was not asked for');
    };
    const small = { ...consent, amountUsd: 3 };
    const named = world({ ...snapshot, ...small }, { invented: 'Maple' });
    const taken = await summaryOf(() => named.detach(context({ ...small, ferret: 'invented' })));
    expect(taken).toBe('Take "Maple" (`invented`) out of task F12 and end its share of the $3.00 money limit.');
    expect(taken).toContain('F12');
    expect(taken).toContain('$3.00');
    expect(taken).not.toContain('this ferret');
    const bare = world({ ...snapshot, ...small });
    expect(await summaryOf(() => bare.detach(context({ ...small, ferret: 'invented' })))).toContain('`invented`');
    // z1: the sentence names the AMOUNT in force ($25.00 approved), never the usual setting ($3.00).
    const approved = world({ ...snapshot }, { invented: 'Maple' });
    const taken25 = await summaryOf(() => approved.detach(context({ ...consent, ferret: 'invented' })));
    expect(taken25).toBe('Take "Maple" (`invented`) out of task F12 and end its share of the $25.00 money limit.');
    expect(taken25).not.toContain('$3.00');
    const more = await summaryOf(() => world().allow(context(consent)));
    expect(more).toContain('F12');
    expect(more).toContain('$25.00');
  });
});
