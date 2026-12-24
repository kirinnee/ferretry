import { expect, test } from 'bun:test';
import { type TaskId, workSpecOf } from '../../../contract/index.ts';
import { boardTask } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const money = {
  requestedUsd: 25,
  settingUsd: 3,
  maximumUsd: 25,
  settingMaximumUsd: 3,
  source: 'spec',
  settingSource: 'the project’s setting',
};
const id = 'F1' as TaskId;
const world = (allowance = money) =>
  workWorld(
    [
      boardTask({
        askedBy: 'person',
        work: {
          kind: 'make',
          stage: 'spec',
          triage: triage(),
          topic: TOPIC,
          spec: workSpecOf({ version: 3, markdown: '# Spec\n## Limits\n- money: $25\n' }),
        },
      }),
    ],
    { money: () => allowance },
  );

test('an ordinary owner approval stores no lift and reports the setting', async () => {
  const w = world();
  const result = await w.spec.approve(id, { version: 3 }, { kind: 'owner' });
  expect(w.store.moneyApprovals.get(id)).toBeUndefined();
  expect(result.moneySentence).toContain('The amount stays at $3.00');
});

test('an unproved amount or a stale version writes nothing', async () => {
  for (const proof of [undefined, { version: 4, usd: 25 }, { version: 3, usd: 250 }]) {
    const w = world();
    await expect(
      w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, proof),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(w.store.cards.get(id)?.work?.spec?.approved).toBeUndefined();
  }
});

test('a trusted route proof stores only its exact version and amount', async () => {
  const w = world();
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  expect(w.store.moneyApprovals.get(id)).toMatchObject({ version: 3, usd: 25 });
  expect((await w.board.view(id)).card.approvedMoneyUsd).toBe(25);
});

test('R11: approving at the setting reports the same tighter amount as the button', async () => {
  const w = world({ ...money, maximumUsd: 2, settingMaximumUsd: 2 });
  const result = await w.spec.approve(id, { version: 3 }, { kind: 'owner' });
  expect(result.moneySentence).toContain('The amount stays at $2.00');
  expect(result.moneySentence).not.toContain('$3.00');
});
