/** Throwaway: snoozed tasks on a real daemon with a made-up GitHub (a `gh` that answers from a file). */
import { afterAll, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';

let daemon: FreshDaemon | undefined;
afterAll(async () => await daemon?.stop());
const say = (line: string) => console.log(`WALK ${new Date().toISOString().slice(11, 19)} ${line}`);

const pr = (number: number, state: 'OPEN' | 'CLOSED' | 'MERGED') => ({
  number, url: `https://github.com/acme/zinc/pull/${number}`, state, isDraft: false, createdAt: '2026-12-01T00:00:00Z',
  mergedAt: state === 'MERGED' ? new Date().toISOString() : null, mergeCommit: state === 'MERGED' ? { oid: 'a'.repeat(40) } : null,
  headRefName: 'made-up', baseRefName: 'main', headRefOid: 'b'.repeat(40), files: { totalCount: 0, nodes: [] }, commits: { nodes: [] },
});
const github = async (root: string, one: 'OPEN' | 'MERGED') =>
  await writeFile(path.join(root, 'gh.json'), JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, p41: pr(41, one), p42: pr(42, 'CLOSED'), releases: { nodes: [] } } } }));

test('snoozed tasks wake by a merge, by a time that passed while the computer was off, by another task; a dead wait asks once', async () => {
  daemon = await startFreshDaemon({
    signedInToClaude: true,
    backgroundDelaySeconds: 1,
    seed: async ({ root, bin }) => {
      await github(root, 'OPEN');
      await writeFile(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> ${root}/gh.log\ncat ${root}/gh.json\n`, { mode: 0o755 });
    },
  });
  const d = daemon;
  const on = await d.call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n' });
  say(`work on: ${on.status} ${on.text.slice(0, 200)}`);
  await d.restart();
  for (let n = 0; n < 60 && (await d.call('GET', '/v1/board/tasks/F1')).json?.code === 'not_found' && n < 5; n += 1) await Bun.sleep(1000);
  const create = async (title: string): Promise<string> => {
    const made = await d.call('POST', '/v1/board/tasks', { kind: 'feature', title, ask: { text: title, source: 'chat' }, projectId: 'unfiled', assignee: 'nova' });
    if (made.status >= 300) say(`create ${made.status} ${made.text.slice(0, 400)}`);
    return made.json.task.id;
  };
  const act = async (id: string, body: unknown) => {
    const done = await d.call('POST', `/v1/board/tasks/${id}`, body);
    say(`${id} ${(body as { action: string }).action} ${done.status} ${done.status >= 300 ? done.text.slice(0, 300) : `lane=${done.json.task?.laneId}`}`);
    return done;
  };
  const read = async (id: string) => (await d.call('GET', `/v1/board/tasks/${id}`)).json.task;
  const until = async (what: string, ok: () => Promise<boolean>, seconds = 130) => {
    const from = Date.now();
    while (Date.now() - from < seconds * 1000) {
      if (await ok().catch(() => false)) return say(`${what}: yes after ${Math.round((Date.now() - from) / 1000)} s`);
      await Bun.sleep(2000);
    }
    say(`${what}: NO after ${seconds} s`);
    say(`gh log: ${(await readFile(path.join(d.root, 'gh.log'), 'utf8').catch(() => 'never asked')).split('\n').slice(0, 2).join(' / ').slice(0, 500)}`);
    say(`tasks: ${JSON.stringify(await Promise.all(['F1', 'F3'].map(async id => (await read(id)).work)))}`);
    say(`daemon: ${(d.logs() + (await readFile(path.join(d.home, 'logs/fyd.log'), 'utf8').catch(() => ''))).split('\n').filter(line => /warn|error|snooze|github/iu.test(line)).slice(-15).join(' | ')}`);
    throw new Error(what);
  };
  const awake = async (id: string) => (await read(id)).work.snooze === undefined;

  const [merge, time, dead, other, waits] = [await create('waits for a merge'), await create('waits for a time'), await create('waits for a dead merge'), await create('the other task'), await create('waits for the other task')];
  const snooze = (...ends: unknown[]) => ({ action: 'snooze', ends, why: 'not yet' });
  await act(merge, snooze({ kind: 'merged', repo: 'acme/zinc', number: 41 }, { kind: 'release', repo: 'acme/zinc' }));
  await act(time, snooze({ kind: 'time', at: new Date(Date.now() + 40_000).toISOString() }));
  await act(dead, snooze({ kind: 'merged', repo: 'acme/zinc', number: 42 }));
  await act(waits, snooze({ kind: 'done', task: other }));
  expect((await act(time, snooze({ kind: 'time', at: '2026-01-01T00:00:00Z' }))).status).toBeGreaterThanOrEqual(400);
  for (const id of [merge, time, dead, waits]) expect((await read(id)).laneId).toBe('parked');

  await d.restart(async () => {
    say('computer off');
    await Bun.sleep(45_000);
  });
  say('computer on');
  await until('the time that passed while it was off', async () => await awake(time));
  expect(await awake(merge)).toBe(false);
  const agendas = async () => {
    const topics = await d.call('GET', '/v1/topics');
    const ids = ((topics.json.topics ?? topics.json.rows ?? []) as { id: string }[]).map(each => each.id);
    if (ids.length === 0) say(`topics ${topics.status} ${topics.text.slice(0, 300)}`);
    const found: { id: string; title: string }[] = [];
    for (const id of ids) found.push(...((await d.call('GET', `/v1/agendas?topic=${id}&state=open`)).json.agendas ?? []));
    return found;
  };
  await until('the owner is asked about the dead wait', async () => (await agendas()).some(each => each.title.includes('What becomes of')));
  say(`gh was asked: ${(await readFile(path.join(d.root, 'gh.log'), 'utf8')).split('\n')[0]?.replace(/fragment.*/u, '').slice(0, 400)}`);
  expect((await read(dead)).laneId).toBe('parked');

  await github(d.root, 'MERGED');
  await act(other, { action: 'drop', reason: 'x' }).catch(() => undefined);
  await until('the merge', async () => await awake(merge));
  say(`history: ${JSON.stringify((await read(merge)).history.slice(-1))}`);
  await until('a dropped task is a dead wait too', async () => (await read(waits)).work.snooze?.toldAt !== undefined);
  const items = (await agendas()).filter(each => each.title.includes('What becomes of'));
  say(`items: ${JSON.stringify(items.map(each => each.title))}`);
  expect(items).toHaveLength(2);

  const item = items.find(each => each.title.includes('dead merge')) as { id: string };
  const full = (await d.call('GET', `/v1/agendas/${item.id}`)).json;
  say(`the item: ${JSON.stringify(full.agenda).slice(0, 1500)}`);
  const answered = await d.call('POST', `/v1/agendas/${item.id}/answer`, { etag: full.etag, reply: { type: 'choice', choice: 'wake' } });
  say(`answer ${answered.status} ${answered.text.slice(0, 200)}`);
  await until('the owner’s answer wakes it', async () => await awake(dead));
  say(`history: ${JSON.stringify((await read(dead)).history.slice(-2))}`);

  await act(waits, { action: 'wake', reason: 'by hand' });
  await d.restart(async () => say('a restart right after it woke'));
  await Bun.sleep(5000);
  await until('the question closes by itself', async () => !(await agendas()).some(each => each.title.includes('What becomes of')));
  say(`warnings: ${d.logs().split('\n').filter(line => /snooze|error/iu.test(line)).slice(0, 8).join(' | ')}`);
}, 900_000);
