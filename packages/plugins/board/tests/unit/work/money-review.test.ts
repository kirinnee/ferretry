import { expect, test } from 'bun:test';
import { CardSchema, CardCreateRequestSchema, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { boardTask } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const id = 'F1' as TaskId;
const world = () =>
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
    {
      money: () => ({
        requestedUsd: 25,
        settingUsd: 3,
        maximumUsd: 25,
        settingMaximumUsd: 3,
        source: 'spec',
        settingSource: 'the project’s setting',
      }),
    },
  );

test('R13: a proved approval keeps the exact older approval body', async () => {
  const w = world();
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  expect(Object.keys(w.store.cards.get(id)?.work?.spec?.approved ?? {}).sort()).toEqual(['at', 'by', 'via']);
});

test('D5: a patch or imported task cannot carry money authority in its body', () => {
  const w = world();
  const task = w.store.cards.get(id);
  expect(task).toBeDefined();
  const spec = task?.work?.spec;
  expect(
    CardSchema.safeParse({
      ...task,
      work: {
        ...task?.work,
        spec: { ...spec, approved: { via: 'owner', by: 'owner', at: '2026-12-24T08:00:00Z', moneyUsd: 25 } },
      },
    }).success,
  ).toBe(false);
});

test('D4: rewriting text at the same version loses the proved amount', async () => {
  const w = world();
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  expect((await w.board.view(id)).card.approvedMoneyUsd).toBe(25);
  const task = w.store.cards.get(id);
  if (task?.work?.spec === undefined) throw new Error('missing fixture');
  w.store.cards.set(id, {
    ...task,
    work: { ...task.work, spec: { ...task.work.spec, markdown: `${task.work.spec.markdown}\nChanged approach.` } },
  });
  expect((await w.board.view(id)).card.approvedMoneyUsd).toBeUndefined();
  expect((await w.spec.approvalState(id, { kind: 'owner' })).moneyAtSetting).toBe(true);
});

test('D5: moving the task body to another home brings no money authority', async () => {
  const w = world();
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  const moved = world();
  const task = w.store.cards.get(id);
  if (task === undefined) throw new Error('missing fixture');
  moved.store.cards.set(id, task);
  expect((await moved.board.view(id)).card.approvedMoneyUsd).toBeUndefined();
  expect((await moved.spec.approvalState(id, { kind: 'owner' })).moneyAtSetting).toBe(true);
  const request = {
    kind: 'feature',
    title: 'Moved task',
    ask: { text: 'Move this invented task.', source: 'https://example.test/move' },
  };
  expect(CardCreateRequestSchema.safeParse(request).success).toBe(true);
  expect(CardCreateRequestSchema.safeParse({ ...request, approvedMoneyUsd: 25 }).success).toBe(false);
  expect(CardSchema.parse({ ...task, approvedMoneyUsd: 25 })).not.toHaveProperty('approvedMoneyUsd');
});

test('R15: the same spec cannot receive a second yes at the setting over its existing proved lift', async () => {
  const w = world();
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  const writes = w.store.writes.length;
  await expect(w.spec.approve(id, { version: 3 }, { kind: 'owner' })).rejects.toMatchObject({ code: 'invalid' });
  expect(w.store.writes).toHaveLength(writes);
  expect((await w.board.view(id)).card.approvedMoneyUsd).toBe(25);
});

test('the lead is told once of an approval with an amount, the same as of one without', async () => {
  const told: string[] = [];
  const w = workWorld(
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
    {
      money: () => ({
        requestedUsd: 25,
        settingUsd: 3,
        maximumUsd: 25,
        settingMaximumUsd: 3,
        source: 'spec',
        settingSource: 'the project’s setting',
      }),
      told: async event => {
        told.push(`${event.verb}:${event.task.id}:v${String(event.version)}`);
      },
    },
  );
  await w.spec.approve(id, { version: 3, maxUsd: 25 }, { kind: 'owner' }, undefined, { version: 3, usd: 25 });
  expect(told).toEqual(['approve:F1:v3']);
});
