/** Login-limit walk (kaiya): a REAL daemon, the offline fake model, a login with a daily hard limit, one loop, a control login. Prints what it SEES. */
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { moneyDaemon, TALK_FERRET } from './daemon.ts';

const T0 = Date.now();
const at = () => `+${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s`;
const log = (line: string) => console.log(`${at()} ${line}`);
const until = async <T>(read: () => Promise<T | undefined>, what: string, ms = 90_000): Promise<T | undefined> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() >= end) {
      log(`TIMEOUT waiting for: ${what}`);
      return undefined;
    }
    await Bun.sleep(500);
  }
};
const spec = `# Login walk\n\n## Goal\n\nKeep the invented file.\n\n## Approach\n\nRun the offline fake model.\n\n## Decisions\n\nKeep all uncommitted work.\n\n## Not doing\n\nNo provider calls.\n\n## Risk\n\nOnly a temporary home is used.\n\n## Done when\n\n- G1: the file is still there\n\n## Built check\n\n- run: true (proves G1)\n`;

const w = await moneyDaemon();
await w.withPath(async () => {
  const ok = async (method: string, path: string, body?: unknown) => {
    const a = await w.call(method, path, body);
    if (a.status < 200 || a.status >= 300) log(`  !! ${method} ${path}: ${a.status} ${a.text.slice(0, 300)}`);
    return { status: a.status, json: a.status < 300 ? a.json() : ({} as any), text: a.text };
  };
  const states = async (ids: Record<string, string>) => {
    const out: string[] = [];
    for (const [name, id] of Object.entries(ids)) {
      const r = await w.call('GET', `/v1/ferrets/${id}`);
      const f = r.status === 200 ? (r.json().ferret ?? r.json()) : undefined;
      out.push(`${name}=${f?.state ?? r.status}`);
    }
    return out.join(' ');
  };
  const asks = () => {
    const db = new Database(join(w.daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
    try {
      return db.query('SELECT id,title,why,state FROM asks').all() as { id: number; title: string; why: string; state: string }[];
    } catch (e) {
      return [{ id: 0, title: `asks unreadable: ${String(e)}`, why: '', state: '' }];
    } finally {
      db.close();
    }
  };
  const dumpAsks = (label: string) => {
    const rows = asks();
    log(`${label}: ${rows.length} ask(s)`);
    for (const r of rows) log(`   ask ${r.id} [${r.state}] ${r.title} | ${r.why.slice(0, 200)}`);
  };
  const rounds = async () => {
    const r = await w.sql<any>("SELECT task,generation,state,reason FROM round_runs");
    const n = await w.sql<any>("SELECT task,n,state,missed FROM rounds ORDER BY n");
    return `runs=${JSON.stringify(r)} rounds=${JSON.stringify(n)}`;
  };

  await w.confirmLogin();
  // The seeded usage.yaml (budgets + zone) is HELD for the owner until confirmed, like any loosening: confirm it, as the owner at the machine.
  {
    const st = await ok('GET', '/v1/config/status');
    for (const p of (st.json.pending ?? []) as { path: string; etag: string }[]) {
      if (p.path !== 'usage.yaml') continue;
      const c = await ok('POST', '/v1/config/confirm', { path: p.path, etag: p.etag });
      log('0. confirmed the seeded ' + p.path + ': HTTP ' + c.status);
    }
    const b = await ok('GET', '/v1/usage/budgets');
    log('   budgets in effect: ' + JSON.stringify(b.json.limits ?? b.json).slice(0, 300));
  }
  log('1. real daemon up; logins talk (daily trigger $0.50, hard $1.00) and calm (no limit); model priced $1 per million input tokens');
  const made = await ok('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Login Walk',
    ask: { text: 'Walk the login limit.', source: 'https://example.test/login-walk' },
    assignee: TALK_FERRET,
  });
  const task = made.json.task?.id as string;
  const triage = {
    kind: 'make', size: 'small', risk: { level: 'low', tags: [] }, emergency: false, assumptions: [], discovery: null,
    clarity: { goalUnclear: false, answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true } },
  };
  await ok('POST', `/v1/board/tasks/${task}/triage`, { triage });
  await ok('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec', reason: 'Ready.' });
  await ok('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec });
  await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1 });
  log(`2. task ${task} approved`);
  await ok('POST', `/v1/rounds/${task}/start`, {
    lead: TALK_FERRET,
    folder: w.work(),
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  });
  const builder = await until(
    async () => (await w.sql<{ ferret: string }>(`SELECT ferret FROM round_roles WHERE task='${task}' AND role='builder'`))[0]?.ferret,
    'the builder',
  );
  if (builder === undefined) return;
  const helperMade = await ok('POST', '/v1/ferrets', { folder: w.work(), parent: builder, runtime: 'claude-default' });
  const helper = (helperMade.json.ferret?.id ?? helperMade.json.id) as string;
  const controlMade = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'calm-rt' });
  const control = (controlMade.json.ferret?.id ?? controlMade.json.id) as string;
  const ids: Record<string, string> = { lead: TALK_FERRET, builder, helper, control };
  await until(async () => ((await states(ids)).includes('helper=starting') ? undefined : true), 'helper up', 30_000);
  for (const id of [builder, helper, control]) await w.appendSpend(id, 0);
  log(`3. loop: lead=${TALK_FERRET} builder=${builder} helper=${helper}; control (login calm)=${control}`);
  log(`   states: ${await states(ids)}`);
  log(`   ${await rounds()}`);

  // (a) the TRIGGER: $0.60 on login talk
  const t1 = Date.now();
  await w.appendSpend(builder, 600_000);
  log('4. spend $0.60 on talk (trigger $0.50 passed, hard $1.00 not yet)');
  await Bun.sleep(25_000);
  const newOnTalk = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
  log(`   (a/h) a NEW ferret on talk: HTTP ${newOnTalk.status} ${newOnTalk.text.slice(0, 260)}`);
  const newOnCalm = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'calm-rt' });
  log(`   control: a NEW ferret on calm: HTTP ${newOnCalm.status}`);
  const helper2 = await ok('POST', '/v1/ferrets', { folder: w.work(), parent: builder, runtime: 'claude-default' });
  log(`   a helper the builder starts on talk: HTTP ${helper2.status} ${helper2.text.slice(0, 200)}`);
  log(`   states: ${await states(ids)}`);
  dumpAsks('   asks at trigger');
  { const b2 = await ok('GET', '/v1/usage/budgets'); log('   meter: ' + JSON.stringify(b2.json.budgets ?? b2.json).slice(0, 400)); }

  // (b) the HARD limit: $1.10
  const spendAt = Date.now();
  await w.appendSpend(helper, 500_000);
  log('5. spend +$0.50 (helper) = $1.10 on talk: hard limit $1.00 passed');
  const seen: Record<string, number> = {};
  await until(async () => {
    const s = await states(ids);
    for (const name of Object.keys(ids)) if (s.includes(`${name}=stopped`) && seen[name] === undefined) seen[name] = Date.now();
    return seen.builder !== undefined && seen.helper !== undefined ? true : undefined;
  }, 'builder and helper stopped', 120_000);
  for (const [n, t] of Object.entries(seen)) log(`   (g) ${n} stopped ${((t - spendAt) / 1000).toFixed(1)}s after the spend`);
  log(`   states: ${await states(ids)}`);
  dumpAsks('   (c) asks after the hard limit');
  log(`   (d) ${await rounds()}`);

  // (d) the loop meanwhile
  for (let i = 1; i <= 6; i += 1) {
    await Bun.sleep(30_000);
    log(`   (d) +${i * 30}s ${await states(ids)} | ${await rounds()}`);
  }
  dumpAsks('   (d) asks 3 minutes later');

  // (f) restart in between
  log('6. daemon restart');
  await w.restart();
  await Bun.sleep(20_000);
  log(`   after restart: ${await states(ids)} | ${await rounds()}`);
  dumpAsks('   (f) asks after restart');

  // (e) raise the limit
  const before = await ok('GET', `/v1/config/file?path=${encodeURIComponent('usage.yaml')}`);
  const text = 'budgets:\n  talk:\n    daily: { trigger: 2.0, hard: 3.0 }\ntimeZone: America/Los_Angeles\n';
  const put = await w.person('PUT', '/v1/config/file', { path: 'usage.yaml', text, etag: before.json.etag });
  log(`7. raise talk to trigger $2 / hard $3 from a paired device: HTTP ${put.status}`);
  const status = await ok('GET', '/v1/config/status');
  const pending = (status.json.pending ?? []).find((p: { path: string }) => p.path === 'usage.yaml');
  log(`   held for the owner: ${pending !== undefined}`);
  await Bun.sleep(20_000);
  log(`   while held: ${await states(ids)} | ${await rounds()}`);
  if (pending !== undefined) await ok('POST', '/v1/config/confirm', { path: 'usage.yaml', etag: pending.etag });
  log('   confirmed at the machine');
  for (let i = 1; i <= 8; i += 1) {
    await Bun.sleep(20_000);
    log(`   (e) +${i * 20}s ${await states(ids)} | ${await rounds()}`);
  }
  const roles = await w.sql<any>(`SELECT role,ferret FROM round_roles WHERE task='${task}'`);
  log(`   (e) roles now: ${JSON.stringify(roles)}`);
  const afterRaise = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
  log(`   a new ferret on talk after the raise: HTTP ${afterRaise.status}`);
  dumpAsks('   asks at the end');
});
await w.stop();
