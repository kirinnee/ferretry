import { expect, test } from 'bun:test';
import { CardSchema, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { specMoneyIdentity } from '../../../daemon/lib/work/money-approval.ts';
import { boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const id = 'F1' as TaskId;
test('R13: task and local money authority commit together in the real worker and survive restart', async () => {
  const w = await boardDbRig();
  try {
    const task = workTask({
      spec: workSpecOf({
        version: 3,
        markdown: '## Limits\n- money: $25\n',
        approved: { via: 'owner', by: 'owner', at: '2026-12-24T08:00:00.000Z' },
      }),
    });
    const identity = specMoneyIdentity(task);
    if (identity === undefined) throw new Error('no identity');
    await w.store.write(id, async () => ({
      task,
      moneyApproval: { ...identity, usd: 25, at: '2026-12-24T08:00:00.000Z' },
      result: null,
    }));
    expect(await w.store.approvedMoneyUsd(task)).toBe(25);
    expect(await w.reopen().store.approvedMoneyUsd(task)).toBe(25);
    const stored = await w.db.read<{ body: string }>('SELECT body FROM tasks WHERE id = ?', [id]);
    if (!stored.ok) throw new Error(stored.error.kind);
    expect(JSON.stringify(stored.value)).not.toContain('moneyUsd');
    expect(JSON.stringify(stored.value)).not.toContain('approvedMoneyUsd');
    const back = await w.store.get(id);
    expect(CardSchema.safeParse(back).success).toBe(true);
    expect(Object.keys(back?.work?.spec?.approved ?? {}).sort()).toEqual(['at', 'by', 'via']);
    expect(w.calls.some(sql => sql.includes('tasks') && sql.includes('INSERT INTO work_money_approvals'))).toBe(true);
  } finally {
    await w.dispose();
  }
});

test('R13: failure in the money row rolls back the approval and its task write', async () => {
  const w = await boardDbRig();
  try {
    const task = workTask({ spec: workSpecOf({ version: 3, markdown: '## Limits\n- money: $25\n' }) });
    await w.store.write(id, async () => ({ task, result: null }));
    if (task.work === undefined) throw new Error('missing work');
    const yes = {
      ...task,
      work: {
        ...task.work,
        spec: workSpecOf({
          version: 3,
          markdown: task.work.spec?.markdown ?? '',
          approved: { via: 'owner', by: 'owner', at: '2026-12-24T08:00:00.000Z' },
        }),
      },
    };
    const identity = specMoneyIdentity(yes);
    if (identity === undefined) throw new Error('no identity');
    await expect(
      w.store.write(id, async () => ({
        task: yes,
        moneyApproval: { ...identity, usd: -1, at: '2026-12-24T08:00:00.000Z' },
        result: null,
      })),
    ).rejects.toBeDefined();
    expect((await w.store.get(id))?.work?.spec?.approved).toBeUndefined();
    expect(await w.store.approvedMoneyUsd(yes)).toBeUndefined();
  } finally {
    await w.dispose();
  }
});
