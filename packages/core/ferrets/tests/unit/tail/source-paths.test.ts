import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { z } from 'zod';
import { maskHandler } from '../../../../kernel/host/hosted/lib/mask-handler.ts';
import { VaultRedaction } from '../../../../vault/daemon/lib/secrets/read-scope.ts';
import { createMaskSupply, type MaskTransport } from '../../../tail/lib/remote-masker.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const SECRET = 'invented-credential-8675309';
const uuid = '00000000-0000-4000-8000-000000000001';
const paths = [
  `/home/invented/.claude/projects/-home-invented-Workspace-${'long-folder-'.repeat(12)}/${uuid}.jsonl`,
  `/home/invented/.codex/sessions/2026/12/20/rollout-2026-12-20T06-00-00-${uuid}.jsonl`,
  `/home/invented/.claude/projects/-home-invented-token-key-demo/${uuid}.jsonl`,
];

const realMasks = () => {
  const redaction = new VaultRedaction({ values: async () => new Map([['INVENTED', SECRET]]) });
  const handler = maskHandler(redaction);
  const transport: MaskTransport = {
    ask: async (ferret, texts) => {
      const answer = await handler({ ferret, texts: [...texts] }, {} as never);
      if (!answer.ok) return answer;
      const value = z.object({ masked: z.array(z.string()), partial: z.array(z.string()) }).parse(answer.value);
      return { ok: true, value };
    },
  };
  return createMaskSupply({ transport, clock: fixedClock() });
};

for (const file of paths)
  test(`real daemon redaction accepts source checkpoint path ${file}`, async () => {
    const supply = realMasks();
    expect(await supply.probe()).toBe(true);
    const rig = tailRig({ masker: supply });
    rig.files.append(file, line('one', `invented words ${SECRET} safely masked`));
    let connection = await rig.connect();
    const attach = () => connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
    expect((await attach()).ok).toBe(true);
    await settle();
    const rows = rig.db.raw.query('SELECT CAST(body AS TEXT) AS body FROM tail_log').all() as { body: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.body).not.toContain(SECRET);
    const view = rig.db.raw.query('SELECT cursors FROM tail_view').get() as { cursors: string };
    expect(Object.values(JSON.parse(view.cursors).sources as Record<string, { file: string }>).at(-1)?.file).toBe(file);
    await rig.restart('restored-path');
    connection = await rig.connect();
    expect((await attach()).ok).toBe(true);
    await settle();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 1 });
    await rig.host.stop();
  });

test('a source path containing an actual configured mask value remains unsafe with the real daemon redaction', async () => {
  const supply = realMasks();
  expect(await supply.probe()).toBe(true);
  const rig = tailRig({ masker: supply });
  const file = `/home/invented/.claude/projects/${SECRET}/${uuid}.jsonl`;
  const connection = await rig.connect();
  expect(
    await connection.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file }),
  ).toMatchObject({ ok: false, error: { reason: 'log-unreadable' } });
  expect(rig.files.watched.get(file)?.size ?? 0).toBe(0);
  expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
  await rig.host.stop();
});
