/** Login-limit walk, run 5 (kaiya): a REAL daemon, the offline fake model, a login with a daily hard limit, one loop, a control login. Prints what it SEES. */
import { readFile } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { moneyDaemon, TALK_FERRET, WITNESS_LEAD } from './daemon.ts';

const T0 = Date.now();
const at = () => `+${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s`;
const log = (line: string) => console.log(`${at()} ${line}`);
const until = async <T>(read: () => Promise<T | undefined>, what: string, ms = 90_000, every = 500): Promise<T | undefined> => {
  const end = Date.now() + ms;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() >= end) {
      log(`TIMEOUT waiting for: ${what}`);
      return undefined;
    }
    await Bun.sleep(every);
  }
};
const spec = `# Login walk\n\n## Goal\n\nKeep the invented file.\n\n## Approach\n\nRun the offline fake model.\n\n## Decisions\n\nKeep all uncommitted work.\n\n## Not doing\n\nNo provider calls.\n\n## Risk\n\nOnly a temporary home is used.\n\n## Fits with the open work\n\n- nothing fits: it is the only task in this invented project\n\n## Done when\n\n- G1: the file is still there\n\n## Built check\n\n- run: true (proves G1)\n`;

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
  const dumpAsks = (label: string, only?: (r: { title: string }) => boolean) => {
    const rows = asks().filter(r => only === undefined || only(r));
    log(`${label}: ${rows.length} ask(s)`);
    for (const r of rows) log(`   ask ${r.id} [${r.state}] ${r.title} | ${r.why.replaceAll('\n', ' / ').slice(0, 400)}`);
  };
  const rounds = async () => {
    const r = await w.sql<any>('SELECT task,generation,state,reason FROM round_runs');
    const n = await w.sql<any>('SELECT task,n,state,missed FROM rounds ORDER BY n');
    return `runs: ${r.map((x: any) => x.task + ' ' + x.state).join(', ')}; rounds: ${n.map((x: any) => x.task + '#' + x.n + ' ' + x.state + ' m' + x.missed).join(', ')}`;
  };
  const roles = async (task: string) => await w.sql<{ role: string; ferret: string }>(`SELECT role,ferret FROM round_roles WHERE task='${task}'`);
  /** The meter of login talk: daily level and spend. */
  const meter = async () => {
    const b = await w.call('GET', '/v1/usage/budgets');
    if (b.status !== 200) return { level: `HTTP ${b.status}`, spent: -1, raw: b.text.slice(0, 200) };
    const j = b.json();
    const talk = (Array.isArray(j) ? j : j.budgets ?? []).find((x: any) => x.login === 'talk')?.budget;
    return { level: talk?.daily?.level ?? talk?.level ?? 'none', spent: talk?.daily?.spentUsd ?? -1, raw: JSON.stringify(talk ?? j).slice(0, 300) };
  };
  const actsLog = async () => await readFile(join(w.harnessDir, 'acts.log'), 'utf8').catch(() => '');
  /** Every column of the asks about usage.yaml, strings cut: who raised them, when, under which key. */
  const rawAsks = (label: string) => {
    const db = new Database(join(w.daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
    try {
      const rows = db.query("SELECT * FROM asks WHERE title LIKE '%usage.yaml%'").all() as Record<string, unknown>[];
      log(label + ': ' + rows.length + ' row(s)');
      for (const r of rows) log('   RAW ' + JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 70) : v]))));
    } catch (e) {
      log(label + ': unreadable ' + String(e));
    } finally {
      db.close();
    }
  };
  const limitItem = (r: { title: string }) => r.title.includes('daily spend limit');

  await w.confirmLogin();
  // A device that REPORTS its zone (as the app does): the words of every sentence then use it.
  { const z = await w.person('POST', '/v1/usage/time-zone', { timeZone: 'America/Los_Angeles' }); log('00. a device reports its time zone America/Los_Angeles: HTTP ' + z.status + ' ' + z.text.slice(0, 120)); }
  // (4) The seed has NO timeZone line and NO confirm: does a first limit take effect at once?
  {
    const st = await ok('GET', '/v1/config/status');
    const pend = (st.json.pending ?? []) as { path: string; etag: string }[];
    log(`0. seeded usage.yaml WITHOUT a timeZone line, not confirmed. Held files: ${pend.map(p => p.path).join(', ') || 'none'}`);
    for (let i = 0; i < 4; i += 1) {
      const b = await ok('GET', '/v1/usage/budgets');
      log(`   budgets in effect at +${i * 5}s: ${JSON.stringify(b.json.limits ?? b.json.budgets ?? b.json).slice(0, 300)}`);
      await Bun.sleep(5000);
    }
    dumpAsks('   asks about usage.yaml', r => r.title.includes('usage.yaml'));
    const still = ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
    for (const p of still) {
      if (p.path !== 'usage.yaml') continue;
      log('   usage.yaml is STILL HELD without a confirm: confirming it now so the walk can go on');
      const c = await ok('POST', '/v1/config/confirm', { path: p.path, etag: p.etag });
      log('   confirmed usage.yaml: HTTP ' + c.status);
    }
    const b = await ok('GET', '/v1/usage/budgets');
    log('   budgets in effect now: ' + JSON.stringify(b.json.limits ?? b.json.budgets ?? b.json).slice(0, 300));
  }
  const makeLoop = async (title: string, lead: string, folder: string, runtimes: Record<string, unknown>, onId?: (id: string) => Promise<void>) => {
    const m = await ok('POST', '/v1/board/tasks', { kind: 'feature', title, ask: { text: 'Walk the login limit.', source: 'https://example.test/login-walk' }, assignee: lead });
    const id = m.json.task?.id as string;
    const tri = { kind: 'make', size: 'small', risk: { level: 'low', tags: [] }, emergency: false, assumptions: [], discovery: null, clarity: { goalUnclear: false, answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true } } };
    await ok('POST', '/v1/board/tasks/' + id + '/triage', { triage: tri, loop: { answer: 'yes', why: 'a mistake here hurts' } });
    await ok('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'spec', reason: 'Ready.' });
    await ok('PUT', '/v1/board/tasks/' + id + '/spec', { markdown: spec });
    await ok('POST', '/v1/board/tasks/' + id + '/spec/approve', { version: 1 });
    await onId?.(id);
    await ok('POST', '/v1/rounds/' + id + '/start', { lead, folder, runtimes });
    return id;
  };
  // SCENE B (first, before any spend): a second loop whose builder ends in the FIRST SECOND. After three 'never ran' answers the round must be MISSED and the next opened: no eternal 'building'.
  {
    const folderTwo = join(w.work(), 'work-two');
    await Bun.spawn(['mkdir', '-p', folderTwo]).exited;
    for (const args of [['init', '--initial-branch=main'], ['-c', 'user.name=Money Fixture', '-c', 'user.email=money@example.test', 'commit', '--allow-empty', '-m', 'Initial fixture']]) {
      const c = Bun.spawn(['git', '-C', folderTwo, ...args], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
      if ((await c.exited) !== 0) log('  !! git ' + args[0] + ' in work-two failed');
    }
    const two = await makeLoop('Login Walk Two', WITNESS_LEAD, folderTwo, { builder: 'calm-rt', reviewers: ['calm-rv'] }, async id => { await Bun.write(join(w.harnessDir, 'instant-task'), id); });
    log('B1. scene B: loop ' + two + ' started; its builder ends in the first second (login calm, no limit)');
    let last = '';
    const seenB = await until(async () => {
      const rs = await w.sql<any>("SELECT task,n,state,missed FROM rounds WHERE task='" + two + "' ORDER BY n");
      const run = await w.sql<any>("SELECT state,reason FROM round_runs WHERE task='" + two + "'");
      const line = JSON.stringify(run) + ' ' + JSON.stringify(rs);
      if (line !== last) { last = line; log('   (B) ' + line); }
      return rs.length >= 2 && rs.some((r: any) => r.missed >= 1 || r.state === 'closed') ? true : undefined;
    }, 'scene B: a missed round and the next one opened', 240_000, 3000);
    log('   (B) result: ' + (seenB === true ? 'a round was missed and the next opened (no eternal building)' : 'NOT seen within 240 s (finish: not seen for B)'));
    log('   (B) builder acts so far:\n' + (await actsLog()).split('\n').filter(l => l.includes(two)).join('\n'));
  }
  log('1. scene A: the limit loop; real daemon up; logins talk (daily trigger $0.50, hard $1.00) and calm (no limit); model priced $1 per million input tokens');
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
  await ok('POST', `/v1/board/tasks/${task}/triage`, { triage, loop: { answer: 'yes', why: 'a mistake here hurts' } });
  await ok('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec', reason: 'Ready.' });
  await ok('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec });
  await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1 });
  log(`2. task ${task} approved`);
  await Bun.write(join(w.harnessDir, 'main-task'), task);
  await ok('POST', `/v1/rounds/${task}/start`, {
    lead: TALK_FERRET,
    folder: w.work(),
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  });
  const builder = await until(async () => (await roles(task)).find(r => r.role === 'builder')?.ferret, 'the builder');
  if (builder === undefined) return;
  {
    const rl = await w.call('POST', `/v1/ferrets/${TALK_FERRET}/resume`, {});
    log(`   RESUME of the lead ${TALK_FERRET}: HTTP ${rl.status} ${rl.text.slice(0, 200)}`);
    await Bun.sleep(8000);
    const lf = await w.call('GET', `/v1/ferrets/${TALK_FERRET}`);
    log(`   lead state 8 s after resume: ${lf.status === 200 ? lf.json().ferret?.state ?? lf.json().state : lf.status}`);
  }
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

  // (a/h) the TRIGGER: $0.60 on login talk; probe ONLY once the meter says so
  await w.appendSpend(builder, 600_000);
  const spent60 = Date.now();
  log('4. spend $0.60 on talk (trigger $0.50 passed, hard $1.00 not yet); waiting for the meter to say so');
  let last = '';
  const lvl = await until(async () => {
    const m = await meter();
    const line = `${m.level} spent=${m.spent}`;
    if (line !== last) { last = line; log(`   meter: ${line}`); }
    return m.level === 'over_trigger' || m.level === 'over_hard' ? m.level : undefined;
  }, 'the meter to say trigger', 150_000, 3000);
  log(`   meter said '${lvl}' ${((Date.now() - spent60) / 1000).toFixed(0)}s after the spend`);
  const newOnTalk = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
  log(`   (a/h) a NEW ferret on talk: HTTP ${newOnTalk.status} ${newOnTalk.text.slice(0, 400)}`);
  const newOnCalm = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'calm-rt' });
  log(`   control: a NEW ferret on calm: HTTP ${newOnCalm.status}`);
  {
    const rb = await w.call('POST', `/v1/ferrets/${WITNESS_LEAD}/resume`, {});
    log(`   (b) at the TRIGGER: a RESUME of the stopped ferret ${WITNESS_LEAD} (login talk): HTTP ${rb.status} ${rb.text.slice(0, 300)}`);
    await Bun.sleep(5000);
    const sb = await w.call('GET', `/v1/ferrets/${WITNESS_LEAD}`);
    log('   (b) its state 5 s later: ' + (sb.status === 200 ? (sb.json().ferret?.state ?? sb.json().state) : 'HTTP ' + sb.status));
  }
  const helper2 = await ok('POST', '/v1/ferrets', { folder: w.work(), parent: builder, runtime: 'claude-default' });
  log(`   a helper the builder starts on talk: HTTP ${helper2.status} ${helper2.text.slice(0, 300)}`);
  log(`   states: ${await states(ids)}`);
  dumpAsks('   asks at trigger', r => !r.title.includes('.yaml') && !r.title.includes('Approv'));

  // (b)(c)(g) the HARD limit: $1.10; poll states and the limit item every 3 s
  const spendAt = Date.now();
  await w.appendSpend(helper, 500_000);
  log('5. spend +$0.50 (helper) = $1.10 on talk: hard limit $1.00 passed');
  const seen: Record<string, number> = {};
  let itemAt: number | undefined;
  let meterHard: number | undefined;
  const stopOrItem = async () => {
    const s = await states(ids);
    for (const name of Object.keys(ids)) if (s.includes(`${name}=stopped`) && seen[name] === undefined) seen[name] = Date.now();
    if (itemAt === undefined && asks().some(limitItem)) itemAt = Date.now();
    if (meterHard === undefined && (await meter()).level === 'over_hard') meterHard = Date.now();
    return seen.builder !== undefined && seen.helper !== undefined && itemAt !== undefined ? true : undefined;
  };
  await until(stopOrItem, 'builder + helper stopped and the limit item', 240_000, 2000);
  for (const [n, t] of Object.entries(seen)) log(`   (g) ${n} stopped ${((t - spendAt) / 1000).toFixed(1)}s after the spend`);
  log(`   (c) meter said 'hard' ${meterHard === undefined ? 'NEVER' : ((meterHard - spendAt) / 1000).toFixed(1) + 's'} after the spend`);
  log(`   (c) the limit item first appeared ${itemAt === undefined ? 'NEVER (240 s)' : ((itemAt - spendAt) / 1000).toFixed(1) + 's after the spend, ' + (seen.builder === undefined ? '?' : ((itemAt - seen.builder) / 1000).toFixed(1)) + 's after the builder stopped'}`);
  log(`   states: ${await states(ids)}`);
  dumpAsks('   (c) the limit item', limitItem);
  const noteFile = join(w.work(), 'unsaved-note.txt');
  const noteRead = async () => (await readFile(noteFile, 'utf8').catch(() => '(MISSING)')).trim();
  log(`   (a) the builder's UNSAVED file (written, never committed) after the limit stop: ${await noteRead()}`);
  log(`   (d) ${await rounds()}`);
  for (let i = 1; i <= 3; i += 1) {
    await Bun.sleep(30_000);
    log(`   (d) +${i * 30}s ${await states(ids)} | ${await rounds()}`);
  }

  // (e) raise the limit; the item's words; then FINISH
  const before = await ok('GET', `/v1/config/file?path=${encodeURIComponent('usage.yaml')}`);
  const askIdsBefore = new Set(asks().map(a => a.id));
  const text = 'budgets:\n  talk:\n    daily: { trigger: 2.0, hard: 3.0 }\n';
  const put = await w.person('PUT', '/v1/config/file', { path: 'usage.yaml', text, etag: before.json.etag });
  log(`7. raise talk to trigger $2 / hard $3 from a paired device: HTTP ${put.status}`);
  const status = await ok('GET', '/v1/config/status');
  const pending = (status.json.pending ?? []).find((p: { path: string }) => p.path === 'usage.yaml');
  log(`   held for the owner: ${pending !== undefined}`);
  rawAsks('   (5) asks about usage.yaml right after the PUT');
  await Bun.sleep(3000);
  for (const a of asks().filter(x => !askIdsBefore.has(x.id))) log(`   THE ITEM (ask ${a.id} [${a.state}]) TITLE: ${a.title}\n      WHY: ${a.why.replaceAll('\n', ' / ')}`);
  await Bun.sleep(7000);
  const rolesBefore = new Set((await roles(task)).map(r => r.ferret));
  await Bun.sleep(10_000);
  log(`   while held: ${await states(ids)} | ${await rounds()}`);
  await Bun.write(join(w.harnessDir, 'commit-on'), 'on');
  const confirmAt = Date.now();
  // The EXACT moment the limit item closes after the confirm: watched every 0.5 s by its own loop.
  void (async () => {
    for (;;) {
      const r = asks().filter(limitItem);
      if (r.length > 0 && r.every(x => x.state !== 'open')) { log(`   (d) the limit item CLOSED ${((Date.now() - confirmAt) / 1000).toFixed(1)}s after the confirm: ${r.map(x => `ask ${x.id} [${x.state}]`).join(' ')}`); return; }
      if (Date.now() - confirmAt > 500_000) { log('   (d) the limit item did NOT close within 500 s of the confirm'); return; }
      await Bun.sleep(500);
    }
  })();
  if (pending !== undefined) await ok('POST', '/v1/config/confirm', { path: 'usage.yaml', etag: pending.etag });
  log('   confirmed at the machine; the made-up builder may now commit');
  // poll every 3 s: when does the meter fall back, when does a new builder appear, when does the run finish?
  let meterOkAt: number | undefined;
  let newBuilderAt: number | undefined;
  let reviewerAt: number | undefined;
  let lastLine = '';
  const finish = await until(async () => {
    const m = await meter();
    if (meterOkAt === undefined && m.level === 'ok') { meterOkAt = Date.now(); log(`   meter back to 'ok' ${((meterOkAt - confirmAt) / 1000).toFixed(0)}s after the confirm`); }
    const rs = await roles(task);
    const nb = rs.find(r => !rolesBefore.has(r.ferret) && (r.role === 'builder' || r.role === 'fixer'));
    if (nb !== undefined && newBuilderAt === undefined) { newBuilderAt = Date.now(); log(`   NEW ${nb.role} ${nb.ferret} in the loop's roles ${((newBuilderAt - confirmAt) / 1000).toFixed(0)}s after the confirm`); ids.builder2 = nb.ferret; }
    const rv = rs.find(r => r.role === 'reviewer');
    if (rv !== undefined && reviewerAt === undefined) { reviewerAt = Date.now(); log(`   REVIEWER ${rv.ferret} started ${((reviewerAt - confirmAt) / 1000).toFixed(0)}s after the confirm`); }
    const line = `${await states(ids)} | ${await rounds()} roles=${rs.map(r => r.role).join(',')}`;
    if (line !== lastLine) { lastLine = line; log(`   (e) ${line}`); }
    const run = (await w.sql<{ state: string }>(`SELECT state FROM round_runs WHERE task='${task}'`))[0]?.state;
    return run !== undefined && run !== 'active' ? run : undefined;
  }, 'the run to finish', 600_000, 3000);
  log(`   FINISH: run state = ${finish ?? 'still active after 420 s (finish: not seen)'}`);
  log(`   (e) final: ${await rounds()}`);
  log(`   roles: ${JSON.stringify(await roles(task))}`);
  log(`   made-up model's acts:\n${(await actsLog()).split('\n').filter(l => !l.includes('START args')).map(l => l.slice(0, 160)).join('\n')}`);
  {
    const db = new Database(join(w.daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
    try {
      const rows = db.query("SELECT * FROM asks WHERE title LIKE '%nobody working%' OR title LIKE '%has stopped%' OR title LIKE '%has ended%' OR title LIKE '%stopped after round%'").all() as Record<string, unknown>[];
      log('   WHAT KIRIN SEES: ' + rows.length + ' item(s) about a task with nobody working on it');
      for (const r of rows) for (const [k, v] of Object.entries(r)) if (v !== null && v !== '' && ['id', 'state', 'title', 'why'].includes(k)) {
        const t = String(v).replaceAll('\n', ' / ');
        for (let i = 0; i < t.length; i += 280) log('      ' + k + (i === 0 ? ': ' : ' (cont.): ') + t.slice(i, i + 280));
      }
    } catch (e) { log('   nobody-working item unreadable: ' + String(e)); } finally { db.close(); }
    log('   lead/helper/builder after the raise: ' + (await states(ids)) + ' (old ids; does anything bring the lead and helper back by itself? compare with the states above)');
  }
  {
    log('   CAUSES (who started/stopped each ferret, when):');
    for (const [name, id] of Object.entries(ids)) {
      const t = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '(no causes.jsonl)');
      for (const l of t.trim().split('\n')) log('      ' + name + ' ' + id.slice(-8) + ': ' + l.slice(0, 330));
    }
    {
      const { readdir } = await import('node:fs/promises');
      const all = (await readdir(join(w.daemon.home, 'state/ferrets')).catch(() => [])).filter(n => !Object.values(ids).includes(n));
      log('   CAUSES of every OTHER ferret (the round builders among them):');
      for (const id of all) {
        const t = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '');
        for (const l of t.trim().split('\n').filter(Boolean)) log('      ' + id.slice(-8) + ': ' + l.slice(0, 330));
      }
    }
    const acts = await actsLog();
    const trap = acts.split('\n').find(l => l.includes('got a signal'));
    const b2 = (acts.split('\n').find(l => l.includes('scene A builder works'))?.match(/./) ? (acts.match(/agent-homes\/(my[0-9a-z]+-[0-9a-f]+)\/launch-settings\.json[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*scene A builder works/)?.[1]) : undefined) ?? ids.builder2;
    if (trap !== undefined) {
      const hhmmss = trap.slice(0, 8);
      const stamp = 'T' + hhmmss.slice(0, 5) + ':' + hhmmss[6];
      const pr2 = async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' }); const o = await new Response(p.stdout).text(); await p.exited; return o; };
      const hits2 = (await pr2(['grep', '-rhIF', '-m', '40', stamp, join(w.daemon.home, 'logs')])).trim().split('\n').filter(Boolean);
      log('   DAEMON LOG lines at ' + stamp + 'x (the ten seconds the builder got its signal): ' + hits2.length);
      for (const l of hits2.slice(0, 40)) log('      ' + l.slice(0, 330));
    }
    const pr = async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' }); const o = await new Response(p.stdout).text(); await p.exited; return o; };
    log('   home top: ' + (await pr(['ls', w.daemon.home])).replaceAll('\n', ' ') + ' | state: ' + (await pr(['ls', join(w.daemon.home, 'state')])).replaceAll('\n', ' '));
    if (b2 !== undefined) {
      const hits = (await pr(['grep', '-rhIF', '-m', '60', b2, join(w.daemon.home, 'logs'), join(w.daemon.home, 'state/logs'), join(w.daemon.home, 'state/rounds')])).trim().split('\n').filter(Boolean);
      log('   DAEMON LOG lines naming the second builder ' + b2 + ': ' + hits.length);
      for (const l of hits.slice(0, 40)) log('      ' + l.slice(0, 330));
    }
  }
  const afterRaise = await ok('POST', '/v1/ferrets', { folder: w.work(), runtime: 'claude-default' });
  log(`   a new ferret on talk after the raise: HTTP ${afterRaise.status}`);
  dumpAsks('   asks at the end', r => !r.title.includes('.yaml') && !r.title.includes('Approv'));
  // (a) the file again, at the end of the run
  log(`   (a) the unsaved file at the end of the run: ${await noteRead()}`);
  // (d) the limit item after the raise, the confirm and the finish
  {
    const rowsNow = () => asks().filter(limitItem).map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ');
    log(`   (d) limit item(s) now, ${((Date.now() - confirmAt) / 1000).toFixed(0)}s after the confirm: ${rowsNow()}`);
    const closed = await until(async () => (asks().filter(limitItem).every(r => r.state !== 'open') ? true : undefined), 'the limit item to close', 150_000, 3000);
    log(`   (d) ${closed === true ? 'the limit item CLOSED' : 'the limit item is STILL OPEN'} ${((Date.now() - confirmAt) / 1000).toFixed(0)}s after the confirm: ${rowsNow()}`);
  }
  // (c) press Resume on the lead after the raise: does it get the result, once?
  {
    const before = (await actsLog()).split('\n').length;
    const rr = await w.call('POST', `/v1/ferrets/${TALK_FERRET}/resume`, {});
    log(`   (c) RESUME of the lead ${TALK_FERRET} after the raise: HTTP ${rr.status} ${rr.text.slice(0, 200)}`);
    await Bun.sleep(45_000);
    const added = (await actsLog()).split('\n').slice(before).filter(l => /START|TYPED|READ/.test(l));
    const typed = added.filter(l => l.includes('TYPED'));
    log(`   (c) the lead after the resume: ${added.length} start/typed/read line(s), ${typed.length} typed message(s)`);
    for (const l of added) log('      ' + l.slice(0, 260));
    log(`   (c) states: ${await states(ids)}`);
    dumpAsks('   (c) asks about the lead', r => r.title.includes('Tal') || r.title.includes('Cedar'));
  }
  // (f) + (e): a third loop on talk whose REVIEWER holds, then a second, higher limit hit the same day
  {
    await Bun.write(join(w.harnessDir, 'reviewer-hold'), 'on');
    const folderThree = join(w.work(), 'work-three');
    await Bun.spawn(['mkdir', '-p', folderThree]).exited;
    for (const args of [['init', '--initial-branch=main'], ['-c', 'user.name=Money Fixture', '-c', 'user.email=money@example.test', 'commit', '--allow-empty', '-m', 'Initial fixture']]) {
      const c = Bun.spawn(['git', '-C', folderThree, ...args], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
      if ((await c.exited) !== 0) log('  !! git ' + args[0] + ' in work-three failed');
    }
    const three = await makeLoop('Login Walk Three', TALK_FERRET, folderThree, { builder: 'claude-default', reviewers: ['other'] });
    log(`   (f) loop ${three} started on talk (builder works 30 s, then the reviewer holds)`);
    const rv = await until(async () => (await roles(three)).find(r => r.role === 'reviewer')?.ferret, 'the reviewer of the third loop', 300_000, 3000);
    if (rv === undefined) { log('   (f) NOT seen: no reviewer started'); return; }
    ids.reviewer3 = rv;
    log(`   (f) reviewer ${rv} started; states: ${await states(ids)}`);
    const itemsBefore = new Set(asks().filter(limitItem).map(r => r.id));
    log(`   (e) limit item(s) before the second hit: ${asks().filter(limitItem).map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ')}`);
    const actsBeforeE = (await actsLog()).split('\n').length;
    await w.appendSpend(rv, 2_500_000);
    const hitAt = Date.now();
    log('   (e) spend +$2.50 on the LIVE reviewer = $3.60 on talk: the NEW hard limit ($3.00) passed (run 8 put it on a STOPPED ferret and nothing happened)');
    let lastM = '';
    let newItemAt: number | undefined;
    let rvStopAt: number | undefined;
    await until(async () => {
      const mm = await meter();
      const ml = `${mm.level} spent=${mm.spent}`;
      if (ml !== lastM) { lastM = ml; log(`   (e) meter: ${ml} (${((Date.now() - hitAt) / 1000).toFixed(0)}s after the spend)`); }
      const st = (await w.call('GET', `/v1/ferrets/${rv}`)).json().ferret?.state;
      if (rvStopAt === undefined && st === 'stopped') { rvStopAt = Date.now(); log(`   (f) the REVIEWER stopped ${((rvStopAt - hitAt) / 1000).toFixed(1)}s after the spend`); }
      const fresh = asks().filter(r => limitItem(r) && !itemsBefore.has(r.id));
      if (newItemAt === undefined && fresh.length > 0) { newItemAt = Date.now(); log(`   (e) a NEW limit item ${((newItemAt - hitAt) / 1000).toFixed(1)}s after the spend: ${fresh.map(r => `ask ${r.id} [${r.state}] ${r.title} | ${r.why.slice(0, 200)}`).join(' ; ')}`); }
      return rvStopAt !== undefined && (newItemAt !== undefined || Date.now() - hitAt > 200_000) ? true : undefined;
    }, 'the reviewer stop and the second item', 330_000, 2000);
    if (newItemAt === undefined) log('   (e) NO new limit item within 200 s of the second hit');
    {
      const heard = (await actsLog()).split('\n').slice(actsBeforeE).filter(l => l.includes('TYPED'));
      log(`   (e) messages typed into any ferret since the second hit: ${heard.length}`);
      for (const l of heard.slice(0, 6)) log('      ' + l.slice(0, 200));
    }
    log(`   (e) all limit items at the end: ${asks().filter(limitItem).map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ')}`);
    const rc = await readFile(join(w.daemon.home, 'state/ferrets', rv, 'causes.jsonl'), 'utf8').catch(() => '(no causes)');
    for (const l of rc.trim().split('\n')) log('      reviewer3 causes: ' + l.slice(0, 330));
    log(`   (f) states at the end: ${await states(ids)}`);
  }
  // End this run's OWN tmux server (its socket lives in the run's own home) before the daemon goes: it is started with exit-empty off and would outlive the run.
  const sock = join(w.daemon.home, 'state/terminals/tmux.sock');
  // Only on a test server, only this run's own socket (inside its own home, an exact path): never on the owner's computer, never a default socket.
  if (import.meta.url.includes('/home/kirin/runs/') && sock.startsWith(w.daemon.home + '/') && (await Bun.file(sock).exists())) {
    const killed = Bun.spawn(['tmux', '-S', sock, 'kill-server'], { stdout: 'pipe', stderr: 'pipe' });
    log('   end of run: tmux kill-server on ' + sock + ' -> exit ' + (await killed.exited));
  } else log('   end of run: no tmux kill (not a server run, or the socket is gone): ' + sock);
});
await w.stop();
process.exit(0);
