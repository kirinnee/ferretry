/**
 * DELETING FERRETS BY AGE, THE FIRST TIME, the whole way on the REAL daemon with the REAL `fy`: the setting is written and confirmed, the
 * owner is told which ferrets are due, nothing goes before their yes and a week has passed, a kept one never goes, and the rest does.
 * The week itself is the one thing that is not waited for: with the daemon down, all but a moment of it is taken off in the file it stands in.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { age } from '../support/each-message-rows.ts';
import { eventually, OverWorld, ScriptedModel } from '../support/over-world.ts';
import { type ScriptedHarness, scriptedClaude } from '../support/scripted-harness.ts';

setDefaultTimeout(600_000);

const model = new ScriptedModel();
let harness: ScriptedHarness;
let world: OverWorld;

beforeAll(async () => {
  harness = scriptedClaude(model);
  world = await OverWorld.start('claude-code', model, { ...harness.options, backgroundDelaySeconds: 0 });
});
afterAll(async () => {
  await world?.daemon.stop();
  await harness?.stop();
});

const why = (): string => world.daemon.logs().slice(-3_000);
const get = async (route: string) => (await world.daemon.call('GET', route)).json;
const stepFile = (): string => path.join(world.daemon.home, 'state/ferrets/delete-warning.json');
const step = async (): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(stepFile(), 'utf8').catch(() => '{}')) as Record<string, unknown>;
const notices = async (): Promise<readonly { id: string; version: number; title: string }[]> => {
  const { rows } = await get('/v1/agenda/asks?state=open&type=task&limit=50');
  const open = (rows as { id: string; title: string }[]).filter(row => row.title.endsWith('due to be deleted'));
  return await Promise.all(
    open.map(async row => ({ ...row, version: (await get(`/v1/agenda/asks/${row.id}`)).version })),
  );
};
const there = async (id: string): Promise<boolean> =>
  (await world.daemon.call('GET', `/v1/ferrets/${id}`)).status === 200;

it('asked first, nothing before the yes and the week, a kept one stays, the others go', async () => {
  const names = ['LEAD-KEPT', 'LEAD-A', 'LEAD-B'];
  const ferrets: string[] = [];
  for (const name of names) ferrets.push(await world.ferret(name, 'hello'));
  const [kept, ...others] = ferrets as [string, ...string[]];
  for (const id of ferrets) {
    await eventually('it is idle', async () => (await get(`/v1/ferrets/${id}`))?.state === 'idle', why);
    await world.daemon.call('POST', `/v1/ferrets/${id}/stop`, {});
    await eventually('it is stopped', async () => (await get(`/v1/ferrets/${id}`))?.state === 'stopped', why);
  }
  const live = await world.ferret('LEAD-LIVE', 'stay');

  // The setting: it destroys, so it waits for the owner's yes, and the question says how it begins.
  await writeFile(
    path.join(world.daemon.home, 'config/retention.yaml'),
    'format: 1\nkinds:\n  # mine\n  ferret:\n    archiveAfter: 72h\n    deleteAfter: 9d\n',
  );
  let pending: { path: string; etag: string } | undefined;
  await eventually(
    'the setting waits for a yes',
    async () => {
      const status = await get('/v1/config/status');
      pending = (status?.pending as { path: string; etag: string }[] | undefined)?.find(
        item => item.path === 'retention.yaml',
      );
      return pending !== undefined;
    },
    why,
  );
  expect(JSON.stringify(pending)).toContain('nothing goes until 7 days after you said yes there');
  const confirmed = await world.daemon.call('POST', '/v1/config/confirm', { path: pending?.path, etag: pending?.etag });
  expect(confirmed.status, confirmed.text).toBe(200);

  await world.daemon.restart(async () => {
    for (const id of ferrets) await age(world.daemon, id);
  });
  await eventually('the owner is told', async () => (await notices()).length === 1, why, 240_000);
  await eventually(
    'all three are listed',
    async () => ((await get('/v1/archived-ferrets?scope=due')).ferrets as unknown[]).length === 3,
    why,
    240_000,
  );

  // Keep one, then a restart: one notice still, everything still there, and the Keep holds.
  const press = await world.daemon.call('POST', '/v1/archived-ferrets/keep', { ferrets: [kept], scope: 'due' });
  expect(press.status, press.text).toBe(200);
  await world.daemon.restart();
  await Bun.sleep(5_000);
  const [notice, ...more] = await notices();
  expect(more).toEqual([]);
  if (notice === undefined) throw new Error('the notice is gone');
  for (const id of [...ferrets, live]) expect(await there(id)).toBe(true);
  expect((await step()).step).toBe('told');

  // The yes: the week begins at once, the item is over, and still nothing goes.
  const old = await world.daemon.call('POST', '/v1/archived-ferrets/deleting', { choice: 'begin', ask: 'A999' });
  expect(old.status, old.text).toBe(409);
  const yes = await world.daemon.call('POST', '/v1/archived-ferrets/deleting', { choice: 'begin', ask: notice.id });
  expect(yes.status, yes.text).toBe(200);
  expect((await step()).step).toBe('counting');
  await world.daemon.restart();
  expect(await notices()).toEqual([]);
  expect(Number((await step()).leftMs)).toBeGreaterThan(6.9 * 86_400_000);
  for (const each of ferrets) expect(await there(each)).toBe(true);

  // The week is over: the two go, the kept one and the live one stay, also from a command.
  await world.daemon.restart(async () => {
    await writeFile(stepFile(), JSON.stringify({ ...(await step()), leftMs: 1 }));
  });
  for (const each of others) {
    await eventually('it is deleted', async () => !(await there(each)), why, 240_000);
    expect(await world.daemon.call('GET', `/v1/ferrets/${each}`)).toMatchObject({
      status: 410,
      json: { code: 'ferret_purged' },
    });
  }
  expect(await step()).toMatchObject({ step: 'begun', afterMs: 9 * 86_400_000 });
  const purged = await world.fy('purge', '--kind', 'ferret', '--yes').done(60_000);
  expect(purged.out, purged.err).not.toContain('Deleted 1');
  expect(await there(kept)).toBe(true);
  expect(await there(live)).toBe(true);
  expect(await notices()).toEqual([]);

  // Let go now that it runs: it stays a day more, also from a command, and the list says until when. With that day over it goes.
  const letGo = await world.daemon.call('POST', '/v1/archived-ferrets/let-go', { ferrets: [kept], scope: 'due' });
  expect(letGo.status, letGo.text).toBe(200);
  const [listed] = letGo.json.ferrets as { id: string; kept: boolean; staysUntil?: string }[];
  expect(listed).toMatchObject({ id: kept, kept: false });
  expect(Date.parse(listed?.staysUntil ?? '') - Date.now()).toBeGreaterThan(23 * 3_600_000);
  await world.fy('purge', '--kind', 'ferret', '--yes').done(60_000);
  expect(await there(kept)).toBe(true);
  const marks = path.join(world.daemon.home, 'state/ferrets/kept-ferrets.json');
  await world.daemon.restart(async () => {
    const file = JSON.parse(await readFile(marks, 'utf8')) as { letGo: Record<string, string> };
    await writeFile(marks, JSON.stringify({ ...file, letGo: { [kept]: '2026-12-01T00:00:00.000Z' } }));
  });
  await eventually('its day is over: it is deleted', async () => !(await there(kept)), why, 240_000);
  expect(await there(live)).toBe(true);

  // Never delete any: the setting's own line goes off, and the rest of the file stays as it was written.
  const never = await world.daemon.call('POST', '/v1/archived-ferrets/deleting', { choice: 'never' });
  expect(never.json, never.text).toMatchObject({ deleteAfterMs: null });
  const written = await readFile(path.join(world.daemon.home, 'config/retention.yaml'), 'utf8');
  expect(written).toMatch(/deleteAfter: ['"]?off/u);
  expect(written).toContain('# mine\n');
  expect(written).toContain('archiveAfter: 72h');
  // The yes went with it: switched on again, it asks again.
  expect(await step()).toEqual({});
});
