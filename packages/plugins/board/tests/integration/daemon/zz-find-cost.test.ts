import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { RoundRoles } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './zz-bf-harness.ts';

/** Throwaway measuring rig (not for merge): what one GET /v1/board/find costs, seed a (200 tasks, none built) or b (1000, 300 built with 1-3 round passes, 5 running). */
const SEED = process.env.BF_SEED ?? 'a';
const TAG = process.env.BF_TAG ?? 'x';
const OUT = process.env.BF_OUT ?? '/tmp/bf-out';
const N = SEED === 'a' ? 200 : 1000;
const BUILT = SEED === 'a' ? 0 : 300;
const RUNNING = SEED === 'a' ? 0 : 5;
const WARM = 20;
const ASKS = Number(process.env.BF_ASKS ?? 100);
const tally = (globalThis as unknown as { __bfTally?: Record<string, number> }).__bfTally;
const snap = () => ({ ...(tally ?? {}) });
const delta = (a: Record<string, number>, b: Record<string, number>) => {
  const out: Record<string, number> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out[k] = (b[k] ?? 0) - (a[k] ?? 0);
  return out;
};
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? NaN;
};

/** Seeding only: two writers on one sqlite file may meet 'database is locked' under load; the asks measured below are never retried. */
const again = async <T>(fn: () => Promise<T>): Promise<T> => {
  for (let n = 0; ; n++) {
    try {
      return await fn();
    } catch (error) {
      if (n >= 30 || !String((error as { detail?: unknown }).detail ?? error).includes('locked')) throw error;
      await new Promise(r => setTimeout(r, 100 + n * 50));
    }
  }
};

test(`board find cost seed ${SEED}`, async () => {
  mkdirSync(OUT, { recursive: true });
  const log = (line: string) => {
    console.log(line);
    appendFileSync(`${OUT}/${TAG}-${SEED}.log`, `${line}\n`);
  };
  const rounds = implementDaemon(
    definePlugin({ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [], hooks: { takes: [{ hook: RoundRoles }] } }),
    { build: () => ({ hooks: { 'board.round-roles': () => [{ id: 'rounds', item: { liveRoles: async () => [], oneRuntime: async () => false } }] } }) },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder: '/work/f1' });
  const w = await boot({ realFerrets: { plugins: [rounds] as never, fakes: { ferrets } } });
  const ids: string[] = [];
  const t0 = performance.now();
  const place = async (id: string, lane: string, stage: string) => {
    await w.store.write(id as never, async current => ({
      task: { ...(current as object), laneId: lane, assignee: null, work: { kind: 'make', stage, triage: triage(), spec: APPROVED_SPEC } } as never,
      result: undefined,
    }));
  };
  for (let i = 0; i < N; i += 10) {
    const batch = await Promise.all(Array.from({ length: Math.min(10, N - i) }, (_, j) => again(() => makeTask(w.host, { title: `Made-up task ${i + j}` }))));
    await Promise.all(batch.map(t => again(() => place(t.id, 'ready', 'work'))));
    ids.push(...batch.map(t => t.id));
  }
  // the built ones: 1 to 3 round passes each, then standing at built
  for (let i = 0; i < BUILT; i++) {
    const id = ids[i] as string;
    const passes = 1 + (i % 3);
    for (let k = 0; k < passes; k++) await again(async () => await w.board().work?.roundPassed(id as never, { sha: String(k + 1).repeat(40).slice(0, 40), specVersion: APPROVED_SPEC.version }));
    const now = await w.store.get(id as never);
    if (now?.work?.stage !== 'built') await again(() => place(id, 'built', 'built'));
  }
  const running = ids.slice(BUILT, BUILT + RUNNING);
  if (RUNNING > 0) await again(async () => await w.board().work?.roundsRunning(running as never));
  const project = String((await w.store.get(ids[0] as never))?.projectId);
  log(`seeded ${ids.length} tasks (${BUILT} built passes, ${RUNNING} running) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

  const find = async (query: Record<string, string>) => {
    const r = await w.host.request('GET', '/v1/board/find', { headers: as('owner'), query: { project, limit: '25', ...query } });
    if (r.status !== 200) throw new Error(`find ${String(r.status)} ${r.body.slice(0, 200)}`);
    return r.json<{ tasks: { id: string; lane: string; badges?: string[] }[] }>().tasks;
  };
  const kinds: Record<string, Record<string, string>> = { built: { lane: 'built' }, ready: { lane: 'ready' }, doing: { lane: 'doing' } };
  const result: Record<string, unknown> = { seed: SEED, tag: TAG, tasks: ids.length };
  for (const [name, query] of Object.entries(kinds)) {
    const page = await find(query);
    const badged = page.filter(t => (t.badges ?? []).includes('not-reviewed')).length;
    for (let i = 0; i < WARM; i++) await find(query);
    const ms: number[] = [];
    const before = snap();
    for (let i = 0; i < ASKS; i++) {
      const s = performance.now();
      await find(query);
      ms.push(performance.now() - s);
    }
    const d = delta(before, snap());
    const per = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== 0).map(([k, v]) => [k, +(v / ASKS).toFixed(2)]));
    const row = { rows: page.length, notReviewedBadges: badged, median: +pct(ms, 50).toFixed(2), p95: +pct(ms, 95).toFixed(2), worst: +Math.max(...ms).toFixed(2), perAsk: per };
    result[name] = row;
    log(`${name} ${JSON.stringify(row)}`);
  }
  writeFileSync(`${OUT}/${TAG}-${SEED}.json`, JSON.stringify(result, null, 2));
  expect(ids.length).toBe(N);
  await w.host.stop();
}, 1_200_000);
