/** The topic's word approves plans, never money: an amount above the setting needs the owner's own proof, whoever says yes to the plan. */
import { expect, test } from 'bun:test';
import { type TaskId, workSpecOf } from '../../../contract/index.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { boardTask } from '../../support/board.ts';
import { APPROVED_SPEC, TOPIC, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const money = {
  requestedUsd: 25,
  settingUsd: 3,
  maximumUsd: 25,
  settingMaximumUsd: 3,
  source: 'spec',
  settingSource: 'the project’s setting',
};
const asking = (askedBy: 'person' | 'agent') =>
  boardTask({
    askedBy,
    work: {
      kind: 'make',
      stage: 'spec',
      triage: triage(),
      topic: TOPIC,
      spec: workSpecOf({ version: 3, markdown: '# Spec\n## Limits\n- money: $25\n' }),
    },
  });

test('a topic left to run on its own: the lead’s yes approves the plan, not its $25', async () => {
  const w = workWorld([asking('agent')], { money: () => money, topics: { A7: { autonomy: 'own', pinned: [] } } });
  await expect(
    w.spec.approve(F1, { version: 3, maxUsd: 25 }, LEAD, undefined, { version: 3, usd: 25 }),
  ).rejects.toMatchObject({ code: 'forbidden' });
  expect(w.store.cards.get(F1)?.work?.spec?.approved).toBeUndefined();

  const answer = await w.spec.approve(F1, { version: 3 }, LEAD);
  expect(answer.moneySentence).toContain('The amount stays at $3.00');
  expect(w.store.cards.get(F1)?.work?.spec?.approved?.via).toBe('lead');
  expect(w.store.moneyApprovals.size).toBe(0);
  expect((await w.board.view(F1)).card.approvedMoneyUsd).toBeUndefined();
  expect((await w.spec.approvalState(F1, { kind: 'owner' })).moneyAtSetting).toBe(true);
});

test('a yes that is refused for its money raises no question about the topic; the yes that counts raises it once', async () => {
  const before = boardTask({
    id: F2,
    askedBy: 'person',
    work: { kind: 'make', stage: 'work', topic: TOPIC, spec: APPROVED_SPEC },
  });
  const w = workWorld([asking('person'), before], { money: () => money });
  await expect(w.spec.approve(F1, { version: 3, maxUsd: 25 }, { kind: 'owner' })).rejects.toMatchObject({
    code: 'forbidden',
  });
  expect(w.raised.autonomy).toHaveLength(0);

  await w.spec.approve(F1, { version: 3 }, { kind: 'owner' });
  expect(w.raised.autonomy).toHaveLength(1);
  expect(w.store.moneyApprovals.size).toBe(0);
});
