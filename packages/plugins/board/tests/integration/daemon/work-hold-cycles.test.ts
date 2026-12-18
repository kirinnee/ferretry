import { describe, expect, test } from 'bun:test';
import type { TriageRecord } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

const clear: TriageRecord = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  discovery: null,
  assumptions: [],
  risk: { level: 'low', tags: [] },
  emergency: false,
};

const partly: TriageRecord = {
  ...clear,
  clarity: { ...clear.clarity, answers: { ...clear.clarity.answers, approachKnown: false, noBlockingUnknowns: false } },
  discovery: ['investigation'],
  assumptions: [{ text: 'the approach is unknown', blocking: true }],
};

describe('recorded Work holds participate in both cycle writers (round 7)', () => {
  test.each(
    (['fan-out', 'mitigation', 'scoping'] as const).flatMap(kind =>
      (['depend', 'fan-out'] as const).flatMap(writer =>
        (['undepend', 'override'] as const).map(removed => [kind, writer, removed] as const),
      ),
    ),
  )('%s still refuses a cycle through %s after %s, with the cycle shown', async (kind, writer, removed) => {
    const { host, store } = await boot();
    const parent = await makeTask(host);
    const post = (id: string, suffix: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}${suffix}`, { body: body as never, headers: as('owner') });
    const record =
      kind === 'mitigation'
        ? { ...clear, emergency: true }
        : kind === 'scoping'
          ? { ...partly, clarity: { ...partly.clarity, goalUnclear: true }, discovery: ['scoping'] }
          : partly;
    const routed = await post(parent.id, '/triage', { triage: record });
    expect(routed.status).toBe(200);
    const child =
      kind === 'fan-out'
        ? await makeTask(host, { parent: { id: parent.id } })
        : routed.json<{ made: { id: string }[] }>().made[0]!;
    if (kind === 'fan-out') {
      expect((await post(parent.id, '/stage', { stage: 'discovery' })).status).toBe(200);
      expect(
        (
          await post(parent.id, '/stage', {
            stage: 'discovery',
            discovery: { outcome: { outcome: 'fanned-out', children: [child.id] } },
          })
        ).status,
      ).toBe(200);
    }
    const removal =
      removed === 'undepend'
        ? { action: 'undepend', task: { id: child.id }, reason: 'remove the visible wait' }
        : {
            action: 'depend',
            task: { id: child.id },
            until: 'done-after',
            override: { reason: 'waive the visible wait' },
          };
    expect((await post(parent.id, '', removal)).status).toBe(200);
    if (writer === 'depend') {
      const refused = await post(child.id, '', { action: 'depend', task: { id: parent.id }, until: 'done-after' });
      expect(refused.status).toBe(409);
      expect(refused.json<{ error: string }>().error).toContain(`&${child.id} -> &${parent.id} -> &${child.id}`);
      const legacy = await post(child.id, '', { action: 'depend', task: { id: parent.id }, until: 'shipped' });
      expect(legacy.status).toBe(409);
      expect(legacy.json<{ error: string }>().error).toContain(`&${child.id} -> &${parent.id} -> &${child.id}`);
    } else {
      const grandchild = await makeTask(host, { parent: { id: child.id } });
      const kindOfChild = kind === 'mitigation' ? 'act' : kind === 'scoping' ? 'find-out' : 'make';
      expect((await post(child.id, '/triage', { triage: { ...partly, kind: kindOfChild } })).status).toBe(200);
      expect((await post(child.id, '/stage', { stage: 'discovery' })).status).toBe(200);
      expect(
        (await post(grandchild.id, '', { action: 'depend', task: { id: parent.id }, until: 'done-after' })).status,
      ).toBe(200);
      const refused = await post(child.id, '/stage', {
        stage: 'discovery',
        discovery: { outcome: { outcome: 'fanned-out', children: [grandchild.id] } },
      });
      expect(refused.status).toBe(400);
      expect(refused.json<{ error: string }>().error).toContain(
        `&${child.id} -> &${grandchild.id} -> &${parent.id} -> &${child.id}`,
      );
    }
    expect((await store.get(child.id as never))?.dependsOn).toEqual([]);
  });

  test.each(['overridden', 'freed'] as const)('fan-out accepts a reverse wait the owner %s (round 6)', async how => {
    const { host } = await boot();
    const parent = await makeTask(host);
    const child = await makeTask(host, { parent: { id: parent.id } });
    const post = (id: string, suffix: string, body: unknown) =>
      host.request('POST', `/v1/board/tasks/${id}${suffix}`, { body: body as never, headers: as('owner') });
    expect((await post(parent.id, '/triage', { triage: partly })).status).toBe(200);
    expect((await post(parent.id, '/stage', { stage: 'discovery' })).status).toBe(200);
    expect(
      (
        await post(child.id, '', {
          action: 'depend',
          task: { id: parent.id },
          until: 'done-after',
          ...(how === 'overridden' ? { override: { reason: 'child can work independently' } } : {}),
        })
      ).status,
    ).toBe(200);
    if (how === 'freed')
      expect(
        (
          await post(child.id, '', {
            action: 'unblock',
            kind: 'done-after',
            on: { id: parent.id },
            reason: 'child can work independently',
          })
        ).status,
      ).toBe(200);
    const fanned = await post(parent.id, '/stage', {
      stage: 'discovery',
      discovery: { outcome: { outcome: 'fanned-out', children: [child.id] } },
    });
    expect(fanned.status).toBe(200);
  });
});
