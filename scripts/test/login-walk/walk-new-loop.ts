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
  // ───────────────────────── the NEW loop: the login limit in the middle of a round ─────────────────────────
  const pr = async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' }); const o = await new Response(p.stdout).text(); await p.exited; return o.trim(); };
  const gitIn = async (dir: string, ...args: string[]) => await pr(['git', '-C', dir, ...args]);
  const seenLines = new Set<string>();
  const newActs = async () => (await actsLog()).split('\n').filter(l => l !== '' && !l.includes(' START args(') && !seenLines.has(l) && (seenLines.add(l), true));
  const dumpActs = async (why: string) => { const n = await newActs(); log(`   [acts ${why}] ${n.length} new line(s)`); for (const l of n.slice(0, 40)) log('      ' + l.slice(0, 250)); };
  const onlyFerrets = async () => {
    const r = await w.call('GET', '/v1/ferrets');
    const list = (r.status === 200 ? (r.json().ferrets ?? r.json()) : []) as any[];
    return list.map(f => `${String(f.id).slice(-8)}:${f.name ?? ''}:${f.role ?? ''}:${f.runtime ?? ''}:${f.state}`).join('  ');
  };
  const loopRead = async (task: string) => {
    const l = await w.call('GET', `/v1/rounds/${task}/loop`);
    const run = await w.call('GET', `/v1/rounds/${task}/run`);
    const r = run.status === 200 ? run.json() : {};
    return `run=${r.state ?? run.status}${r.reason ? ' reason=' + String(r.reason).slice(0, 160) : ''} loopword=${r.config?.loop ?? '-'} | ${l.status === 200 ? JSON.stringify(l.json()).slice(0, 900) : 'loop HTTP ' + l.status}`;
  };
  const refsOf = async (task: string) => `lead folder: status=[${(await gitIn(w.work(), 'status', '--short')).replaceAll('\n', ' ')}] branches=[${(await gitIn(w.work(), 'branch', '--list', '--format=%(refname:short)@%(objectname:short)')).replaceAll('\n', ' ')}] loopRefs=[${(await gitIn(w.work(), 'for-each-ref', '--format=%(refname)@%(objectname:short)', 'refs/ferretry/loops')).replaceAll('\n', ' ')}] worktrees=[${(await pr(['ls', join(w.daemon.home, '..', 'work-talk-worktrees', 'loops')]).catch(() => '')).replaceAll('\n', ' ')}]`;
  const tries = async () => {
    // Where the loop's try folders are: next to the daemon home, any `*-worktrees/loops/*`.
    const base = await pr(['sh', '-c', `ls -d ${join(w.daemon.home, '..')}/*worktrees/loops/* ${w.daemon.home}-worktrees/loops/* 2>/dev/null`]);
    return base.split('\n').filter(Boolean);
  };
  const limitRows = () => asks().filter(limitItem).map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ') || '(none)';
  const itemsAbout = () => asks().filter(r => !r.title.includes('.yaml') && !r.title.includes('Approv')).map(r => `ask ${r.id} [${r.state}] ${r.title} | ${r.why.replaceAll('\n', ' / ').slice(0, 300)}`);

  // the lead must be alive to be told
  { const rl = await w.call('POST', `/v1/ferrets/${TALK_FERRET}/resume`, {}); log(`   lead resumed: HTTP ${rl.status}`); await Bun.sleep(8000); }
  const sql = await w.sql<any>("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'round%' OR name LIKE 'loop%'").catch(() => []);
  log('   loop tables: ' + sql.map((x: any) => x.name).join(','));

  {
    const inv = await w.call('GET', '/v1/plugins');
    log('   PLUGINS: HTTP ' + inv.status + ' ' + inv.text.slice(0, 1400));
    const st0 = await w.call('GET', '/v1/config/status');
    log('   CONFIG STATUS: ' + st0.text.slice(0, 900));
    {
      // Turning Loops on is held for the owner (it starts off): confirm it at the machine, as the owner would.
      const held = ((st0.json().pending ?? []) as { path: string; etag: string }[]).find(p => p.path === 'plugins.yaml');
      if (held !== undefined) {
        const c = await w.call('POST', '/v1/config/confirm', { path: 'plugins.yaml', etag: held.etag });
        log('   confirmed plugins.yaml (Loops on): HTTP ' + c.status + ' ' + c.text.slice(0, 300));
        for (let i = 0; i < 4; i += 1) {
          await Bun.sleep(2500);
          const inv2 = await w.call('GET', '/v1/plugins');
          const on = (inv2.json().plugins ?? []).find((p: any) => p.id === 'loops')?.on;
          if (on === true) { log('   Loops is ON after ' + ((i + 1) * 2.5) + ' s'); break; }
          if (i === 3) {
            log('   Loops is still OFF after 30 s: the daemon is restarted over the same home (a plugin switch takes effect at a start)');
            const url = await w.restart();
            log('   restarted: ' + url);
            for (let j = 0; j < 20; j += 1) {
              await Bun.sleep(3000);
              const inv3 = await w.call('GET', '/v1/plugins').catch(() => ({ status: 0, json: () => ({}) }) as any);
              const on3 = (inv3.status === 200 ? inv3.json().plugins ?? [] : []).find((p: any) => p.id === 'loops')?.on;
              if (on3 === true) { log('   Loops is ON after the restart (' + ((j + 1) * 3) + ' s)'); break; }
              if (j === 19) log('   Loops still OFF after the restart');
            }
            const rl2 = await w.call('POST', '/v1/ferrets/' + TALK_FERRET + '/resume', {}); log('   lead resumed again: HTTP ' + rl2.status); await Bun.sleep(8000);
          }
        }
      }
    }
    const pf = await w.call('GET', '/v1/config/file?path=plugins.yaml');
    log('   plugins.yaml: HTTP ' + pf.status + ' ' + pf.text.slice(0, 500));
  }
  const made = await ok('POST', '/v1/board/tasks', { kind: 'feature', title: 'Login Walk New Loop', ask: { text: 'Walk the login limit in the middle of a round.', source: 'https://example.test/login-walk' }, assignee: TALK_FERRET });
  const task = made.json.task?.id as string;
  const tri = { kind: 'make', size: 'small', risk: { level: 'low', tags: [] }, emergency: false, assumptions: [], discovery: null, clarity: { goalUnclear: false, answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true } } };
  await ok('POST', `/v1/board/tasks/${task}/triage`, { triage: tri, loop: { answer: 'yes', why: 'a mistake here hurts' } });
  await ok('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec', reason: 'Ready.' });
  await ok('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec });
  await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1 });
  log(`S1. task ${task} approved; lead folder before: ${await refsOf(task)}`);
  await Bun.write(join(w.harnessDir, 'reviewer-hold'), 'on');
  if ((process.env.WALK_SCENE ?? 'main') === 'cap') {
    await Bun.write(join(w.harnessDir, 'builder-finish'), 'on');
    const lf = await w.call('GET', '/v1/config/file?path=loops.yaml');
    const put = await w.person('PUT', '/v1/config/file', { path: 'loops.yaml', text: 'build:\n  makers: 2\n  areas: 3\n', ...(lf.status === 200 && lf.json().etag ? { etag: lf.json().etag } : {}) });
    log('   loops.yaml build.areas 6 (six reviewers): HTTP ' + put.status + ' ' + put.text.slice(0, 200));
    await Bun.sleep(3000);
    const st1 = await w.call('GET', '/v1/config/status');
    for (const p of (st1.json().pending ?? []) as { path: string; etag: string }[]) { const c = await w.call('POST', '/v1/config/confirm', { path: p.path, etag: p.etag }); log('   confirmed ' + p.path + ': HTTP ' + c.status); }
  }
  const T_START = Date.now();
  const start = await ok('POST', `/v1/rounds/${task}/start`, { lead: TALK_FERRET, folder: w.work(), runtimes: { builder: 'claude-default', reviewers: (process.env.WALK_SCENE ?? 'main') === 'cap' ? ['steady-rt', 'calm-rv'] : ['steady-rt'] } });
  log(`   start: HTTP ${start.status} ${start.text.slice(0, 300)}`);
  log(`   THE LOOP WORD: ${await loopRead(task)}`);
  // the builder shows itself in acts.log
  if (start.status !== 200) { log('NOT STARTED: the loop could not be started (see above); the walk ends'); await w.stop(); process.exit(0); }
  const SCENE = process.env.WALK_SCENE ?? 'main';
  if (SCENE === 'stop') {
    const bId = await until(async () => { const l = (await actsLog()).split('\n').find(x => x.includes('BUILDER part-1 committed')); return l === undefined ? undefined : l.split(' ')[1]; }, 'the builder to write part-1', 120_000, 1500);
    if (bId === undefined) { log('NOT SEEN: no builder'); }
    else {
      log('T1. builder ' + bId + ' works; the owner stops it now (no spend, no limit)');
      const t0 = Date.now(); const leadFrom = (await actsLog()).split('\n').length;
      const sp = await w.call('POST', '/v1/ferrets/' + bId + '/stop?how=polite', { reason: 'the owner stopped it' });
      log('   stop: HTTP ' + sp.status + ' ' + sp.text.slice(0, 200));
      let last = ''; let lastF = '';
      await until(async () => {
        const l = await loopRead(task); if (l !== last) { last = l; log('   (' + ((Date.now() - t0) / 1000).toFixed(0) + 's) ' + l.slice(0, 700)); }
        const f = await onlyFerrets(); if (f !== lastF) { lastF = f; log('   ferrets: ' + f); }
        for (const x of await newActs()) log('      ' + x.slice(0, 260));
        return Date.now() - t0 > 150_000 ? true : undefined;
      }, 'a look at 150 s after the owner stop', 200_000, 3000);
      log('   items: ' + (itemsAbout().join(' || ') || '(none)'));
      log('   lead folder: ' + (await refsOf(task)));
      const leadLines = (await actsLog()).split('\n').slice(leadFrom).filter(l => l.includes(' ' + TALK_FERRET + ' TYPED'));
      log('   lines typed into the lead since the stop: ' + leadLines.length); for (const l of leadLines.slice(0, 5)) log('      ' + l.slice(0, 300));
      log('   round_roles: ' + JSON.stringify(await w.sql<any>('SELECT * FROM round_roles').catch(() => [])).slice(0, 900));
      log('   round_starts: ' + JSON.stringify((await w.sql<any>('SELECT task,round,slot,visit,generation,role,request_id FROM round_starts').catch(() => []))).slice(0, 900));
      // T2: the owner brings the OLD builder back
      const t1 = Date.now(); const leadFrom2 = (await actsLog()).split('\n').length;
      const rs = await w.call('POST', '/v1/ferrets/' + bId + '/resume', {});
      log('T2. the owner brings the old builder back (resume): HTTP ' + rs.status + ' ' + rs.text.slice(0, 200));
      let last2 = ''; let lastF2 = '';
      await until(async () => {
        const l = await loopRead(task); if (l !== last2) { last2 = l; log('   (+' + ((Date.now() - t1) / 1000).toFixed(0) + 's) ' + l.slice(0, 500)); }
        const f = await onlyFerrets(); if (f !== lastF2) { lastF2 = f; log('   ferrets: ' + f); }
        for (const x of await newActs()) log('      ' + x.slice(0, 260));
        return Date.now() - t1 > 90_000 ? true : undefined;
      }, 'a look at 90 s after the old builder is back', 150_000, 3000);
      const leadLines2 = (await actsLog()).split('\n').slice(leadFrom2).filter(l => l.includes(' ' + TALK_FERRET + ' TYPED'));
      log('   lines typed into the lead since the resume: ' + leadLines2.length); for (const l of leadLines2.slice(0, 5)) log('      ' + l.slice(0, 300));
      log('   items: ' + (itemsAbout().join(' || ') || '(none)'));
      log('   the old builder now: ' + (await onlyFerrets()));
      for (const [i, id] of [bId].entries()) { const t = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '(none)'); for (const l of t.trim().split('\n')) log('      causes of builder ' + i + ': ' + l.slice(0, 300)); }
    }
    log('   all acts: ' + (await actsLog()).split('\n').filter(l => /BUILDER|REVIEWER/.test(l)).map(l => l.slice(0, 160)).join(' // ').slice(0, 2500));
    await w.stop(); process.exit(0);
  }
  if (SCENE === 'cap') {
    const t0 = Date.now(); let maxLive = 0; let last = ''; let lastF = ''; const leadFrom = (await actsLog()).split('\n').length;
    await until(async () => {
      const f = await onlyFerrets();
      const liveRev = f.split('  ').filter(x => (x.includes(':steady-rt:') || x.includes(':calm-rv:')) && !x.endsWith(':stopped')).length;
      if (liveRev > maxLive) maxLive = liveRev;
      if (f !== lastF) { lastF = f; log('   (' + ((Date.now() - t0) / 1000).toFixed(0) + 's) live reviewers ' + liveRev + ' | ' + f.slice(0, 600)); }
      const l = await loopRead(task); if (l !== last) { last = l; log('   (' + ((Date.now() - t0) / 1000).toFixed(0) + 's) ' + l.slice(0, 900)); }
      for (const x of await newActs()) log('      ' + x.slice(0, 220));
      return Date.now() - t0 > 100_000 && liveRev > 0 ? true : (Date.now() - t0 > 240_000 ? true : undefined);
    }, 'the reviewers to start', 300_000, 3000);
    log('C1. at most ' + maxLive + ' reviewers live at once (reviewers hold, so none ends)');
    log('   lead lines so far: ' + (await actsLog()).split('\n').slice(leadFrom).filter(l => l.includes(' ' + TALK_FERRET + ' TYPED')).map(l => l.slice(0, 260)).join(' // '));
    log('   round_roles: ' + JSON.stringify(await w.sql<any>('SELECT slot,visit,role,ferret FROM round_roles').catch(() => [])).slice(0, 1200));
    await Bun.spawn(['rm', '-f', join(w.harnessDir, 'reviewer-hold')]).exited;
    log('C2. the reviewers may speak now');
    const t1 = Date.now(); let lastL = ''; let lastG = '';
    const fin = await until(async () => {
      const f = await onlyFerrets(); const liveRev = f.split('  ').filter(x => (x.includes(':steady-rt:') || x.includes(':calm-rv:')) && !x.endsWith(':stopped')).length;
      if (liveRev > maxLive) maxLive = liveRev;
      if (f !== lastG) { lastG = f; log('   (+' + ((Date.now() - t1) / 1000).toFixed(0) + 's) live reviewers ' + liveRev + ' | ' + f.slice(0, 500)); }
      const l = await loopRead(task); if (l !== lastL) { lastL = l; log('   (+' + ((Date.now() - t1) / 1000).toFixed(0) + 's) ' + l.slice(0, 500)); }
      for (const x of await newActs()) if (/REVIEWER START|verdict try/.test(x)) log('      ' + x.slice(0, 200));
      const run = (await w.call('GET', '/v1/rounds/' + task + '/run')).json().state;
      return run !== undefined && run !== 'active' ? run : undefined;
    }, 'the run to finish', 400_000, 3000);
    log('   FINISH: run state = ' + (fin ?? 'still active (not seen)') + '; most reviewers live at once: ' + maxLive);
    log('   lead lines in the whole run: ' + (await actsLog()).split('\n').filter(l => l.includes(' ' + TALK_FERRET + ' TYPED')).map(l => l.slice(0, 300)).join(' // '));
    log('   round_roles: ' + JSON.stringify(await w.sql<any>('SELECT slot,visit,role,ferret FROM round_roles').catch(() => [])).slice(0, 1200));
    await w.stop(); process.exit(0);
  }
  const builderId = await until(async () => { const l = (await actsLog()).split('\n').find(x => x.includes('BUILDER part-1 committed')); return l === undefined ? undefined : l.split(' ')[1]; }, 'the builder to write part-1', 120_000, 1500);
  await dumpActs('after start');
  if (builderId === undefined) { log('NOT SEEN: no builder started; the walk ends'); log(await loopRead(task)); }
  else {
    log(`S1. builder ferret ${builderId}; ferrets: ${await onlyFerrets()}`);
    log(`   try folders: ${(await tries()).join(' ')}`);
    log(`   lead folder now: ${await refsOf(task)}`);
    const builderFolder = (await tries())[0];
    if (builderFolder !== undefined) log(`   builder folder: ${builderFolder}: status=[${(await gitIn(builderFolder, 'status', '--short')).replaceAll('\n', ' ')}] log=[${(await gitIn(builderFolder, 'log', '--oneline', '-3')).replaceAll('\n', ' ')}]`);
    // ── S2: the builder's login (talk) runs out while it works ──
    await w.appendSpend(builderId, 1_100_000);
    const hit = Date.now();
    log('S2. spend $1.10 on the builder (login talk, hard limit $1.00)');
    let stoppedAt: number | undefined; let lastL = ''; let lastF = '';
    await until(async () => {
      const st = (await w.call('GET', `/v1/ferrets/${builderId}`)).json().ferret?.state ?? (await w.call('GET', `/v1/ferrets/${builderId}`)).json().state;
      if (stoppedAt === undefined && st === 'stopped') { stoppedAt = Date.now(); log(`   builder STOPPED ${((stoppedAt - hit) / 1000).toFixed(1)}s after the spend`); }
      const l = await loopRead(task); if (l !== lastL) { lastL = l; log(`   (${((Date.now() - hit) / 1000).toFixed(0)}s) ${l}`); }
      const f = await onlyFerrets(); if (f !== lastF) { lastF = f; log(`   ferrets: ${f}`); }
      return stoppedAt !== undefined && Date.now() - stoppedAt > 100_000 ? true : undefined;
    }, 'the builder stop + 100 s of looking', 420_000, 3000);
    await dumpActs('after the stop');
    log(`   (nothing squashed?) lead folder: ${await refsOf(task)}`);
    for (const t of await tries()) log(`   try ${t}: status=[${(await gitIn(t, 'status', '--short')).replaceAll('\n', ' ')}] log=[${(await gitIn(t, 'log', '--oneline', '-4')).replaceAll('\n', ' ')}] half.txt=${(await Bun.file(join(t, 'half.txt')).exists()) ? 'there' : 'MISSING'}`);
    log(`   items now: ${itemsAbout().join(' || ') || '(none)'}`);
    log(`   limit item: ${limitRows()}`);
    log(`   ferrets: ${await onlyFerrets()}`);
    {
      const roles = await w.sql<any>('SELECT * FROM round_roles').catch(() => []);
      const starts = await w.sql<any>('SELECT * FROM round_starts').catch(() => []);
      log(`   round_roles rows: ${JSON.stringify(roles).slice(0, 700)}`);
      log(`   round_starts rows: ${JSON.stringify(starts).slice(0, 700)}`);
    }
    // ── S3: the raise of talk (steady stays at $1.00): held, then confirmed at the machine ──
    const before = await ok('GET', `/v1/config/file?path=${encodeURIComponent('usage.yaml')}`);
    const itemsBefore = new Set(asks().map(a => a.id));
    const raise1 = 'budgets:\n  talk:\n    daily: { trigger: 2.0, hard: 3.0 }\n  steady:\n    daily: { trigger: 0.5, hard: 1.0 }\n';
    const put = await w.person('PUT', '/v1/config/file', { path: 'usage.yaml', text: raise1, etag: before.json.etag });
    log(`S3. raise talk to $2/$3 from a paired device: HTTP ${put.status}`);
    await Bun.sleep(8000);
    for (const a of asks().filter(x => !itemsBefore.has(x.id))) log(`   NEW ITEM ask ${a.id} [${a.state}] ${a.title} | ${a.why.replaceAll('\n', ' / ').slice(0, 300)}`);
    log(`   while the raise is HELD (20 s): ferrets ${await onlyFerrets()}`);
    await Bun.sleep(20_000);
    log(`   still no builder? ${(await newActs()).join(' / ').slice(0, 300) || '(no new act lines)'}`);
    const pend = ((await ok('GET', '/v1/config/status')).json.pending ?? []).find((p: { path: string }) => p.path === 'usage.yaml');
    const confirmAt = Date.now();
    if (pend !== undefined) await ok('POST', '/v1/config/confirm', { path: 'usage.yaml', etag: pend.etag });
    log('   confirmed at the machine');
    // The lead shares login talk, so it was stopped too and stays stopped after a raise (by design): the owner presses Resume on it, as the item says.
    void (async () => { await Bun.sleep(40_000); const rl3 = await w.call('POST', '/v1/ferrets/' + TALK_FERRET + '/resume', {}); log('   (+40s) the owner presses Resume on the lead: HTTP ' + rl3.status); })();
    // ── S4: the builder goes on and the reviewers start (they hold) ──
    let reviewersAt: number | undefined; let lastL2 = ''; let lastF2 = ''; let woke: number | undefined;
    await until(async () => {
      const n = await newActs();
      for (const l of n) { log('      ' + l.slice(0, 250)); if (l.includes('BUILDER WOKEN') && woke === undefined) woke = Date.now(); if (l.includes('REVIEWER START') && reviewersAt === undefined) reviewersAt = Date.now(); }
      const l = await loopRead(task); if (l !== lastL2) { lastL2 = l; log(`   (+${((Date.now() - confirmAt) / 1000).toFixed(0)}s) ${l}`); }
      const f = await onlyFerrets(); if (f !== lastF2) { lastF2 = f; log(`   ferrets: ${f}`); }
      return reviewersAt !== undefined && Date.now() - reviewersAt > 12_000 ? true : undefined;
    }, 'the builder to go on and the reviewers to start', 420_000, 3000);
    log(`   builder woken ${woke === undefined ? 'NEVER' : ((woke - confirmAt) / 1000).toFixed(0) + 's after the confirm'}; reviewers started ${reviewersAt === undefined ? 'NEVER' : ((reviewersAt - confirmAt) / 1000).toFixed(0) + 's after the confirm'}`);
    log(`   lead folder: ${await refsOf(task)}`);
    log(`   branch loop/${task}: ${await gitIn(w.work(), 'log', '--oneline', '--stat', '-3', `loop/${task}`).catch(() => '')}`);
    for (const t of await tries()) log(`   try ${t}: status=[${(await gitIn(t, 'status', '--short')).replaceAll('\n', ' ')}] log=[${(await gitIn(t, 'log', '--oneline', '-4')).replaceAll('\n', ' ')}]`);
    log(`   items now: ${itemsAbout().join(' || ') || '(none)'}`);
    log(`   limit item: ${limitRows()}`);
    // ── S5: a reviewer's login (steady) runs out while the reviewers hold ──
    const reviewerIds = [...new Set((await actsLog()).split('\n').filter(l => l.includes('REVIEWER START')).map(l => l.split(' ')[1]))];
    log(`S5. reviewers seen: ${reviewerIds.join(', ') || '(none)'}`);
    if (reviewerIds.length > 0) {
      const target = reviewerIds[0]!;
      const lineBefore = (await actsLog()).split('\n').length;
      await w.appendSpend(target, 1_100_000);
      const hit2 = Date.now();
      log(`   spend $1.10 on reviewer ${target} (login steady, hard limit $1.00)`);
      let lastL3 = ''; let lastF3 = ''; let rvStop: number | undefined;
      await until(async () => {
        const st = (await w.call('GET', `/v1/ferrets/${target}`)).json().ferret?.state ?? (await w.call('GET', `/v1/ferrets/${target}`)).json().state;
        if (rvStop === undefined && st === 'stopped') { rvStop = Date.now(); log(`   reviewer ${target} STOPPED ${((rvStop - hit2) / 1000).toFixed(1)}s after the spend`); }
        const l = await loopRead(task); if (l !== lastL3) { lastL3 = l; log(`   (${((Date.now() - hit2) / 1000).toFixed(0)}s) ${l}`); }
        const f = await onlyFerrets(); if (f !== lastF3) { lastF3 = f; log(`   ferrets: ${f}`); }
        return rvStop !== undefined && Date.now() - rvStop > 90_000 ? true : undefined;
      }, 'the reviewer stop + 90 s of looking', 420_000, 3000);
      await dumpActs('after the reviewer stop');
      const lead = (await actsLog()).split('\n').slice(lineBefore).filter(l => l.includes(` ${TALK_FERRET} TYPED`));
      log(`   lines typed into the LEAD since the spend: ${lead.length}`);
      for (const l of lead.slice(0, 5)) log('      ' + l.slice(0, 280));
      log(`   items now: ${itemsAbout().join(' || ') || '(none)'}`);
      log(`   limit item: ${limitRows()}`);
      {
        const roles = await w.sql<any>('SELECT * FROM round_roles').catch(() => []);
        const starts = await w.sql<any>('SELECT * FROM round_starts').catch(() => []);
        log(`   round_roles rows: ${JSON.stringify(roles).slice(0, 900)}`);
        log(`   round_starts rows: ${JSON.stringify(starts).slice(0, 900)}`);
      }
      // ── S6: raise steady too, let the reviewers speak; the loop should pass ──
      await Bun.sleep(100);
      await Bun.write(join(w.harnessDir, 'builder-finish'), 'on');
      const b2 = await ok('GET', `/v1/config/file?path=${encodeURIComponent('usage.yaml')}`);
      const raise2 = 'budgets:\n  talk:\n    daily: { trigger: 2.0, hard: 3.0 }\n  steady:\n    daily: { trigger: 2.0, hard: 3.0 }\n';
      const put2 = await w.person('PUT', '/v1/config/file', { path: 'usage.yaml', text: raise2, etag: b2.json.etag });
      log(`S6. raise steady to $2/$3: HTTP ${put2.status}`);
      await Bun.sleep(8000);
      await Bun.spawn(['rm', '-f', join(w.harnessDir, 'reviewer-hold')]).exited;
      const pend2 = ((await ok('GET', '/v1/config/status')).json.pending ?? []).find((p: { path: string }) => p.path === 'usage.yaml');
      const confirm2 = Date.now();
      if (pend2 !== undefined) await ok('POST', '/v1/config/confirm', { path: 'usage.yaml', etag: pend2.etag });
      log('   confirmed; the reviewers may now speak');
      let lastL4 = ''; let lastF4 = '';
      const fin = await until(async () => {
        for (const l of await newActs()) log('      ' + l.slice(0, 250));
        const l = await loopRead(task); if (l !== lastL4) { lastL4 = l; log(`   (+${((Date.now() - confirm2) / 1000).toFixed(0)}s) ${l}`); }
        const f = await onlyFerrets(); if (f !== lastF4) { lastF4 = f; log(`   ferrets: ${f}`); }
        const run = (await w.call('GET', `/v1/rounds/${task}/run`)).json().state;
        return run !== undefined && run !== 'active' ? run : undefined;
      }, 'the run to finish', 420_000, 3000);
      log(`   FINISH: run state = ${fin ?? 'still active after 420 s (not seen)'}`);
      log(`   branch loop/${task}: ${await gitIn(w.work(), 'log', '--oneline', '--stat', '-4', `loop/${task}`).catch(() => '')}`);
      log(`   lead folder: ${await refsOf(task)}`);
      log(`   try folders left: ${(await tries()).join(' ') || '(none)'}`);
      const lead2 = (await actsLog()).split('\n').filter(l => l.includes(` ${TALK_FERRET} TYPED`));
      log(`   ALL lines typed into the lead in the whole run: ${lead2.length}`);
      for (const l of lead2.slice(0, 12)) log('      ' + l.slice(0, 300));
      log(`   items at the end: ${itemsAbout().join(' || ') || '(none)'}`);
      log(`   limit items: ${limitRows()}`);
      log(`   ferrets at the end: ${await onlyFerrets()}`);
    }
  }
  log(`   all acts (long): ${(await actsLog()).split('\n').filter(l => /BUILDER|REVIEWER|signal done|verdict try/.test(l)).map(l => l.slice(0, 200)).join(' // ').slice(0, 3500)}`);
  const sock = join(w.daemon.home, 'state/terminals/tmux.sock');
  if (import.meta.url.includes('/home/kirin/runs/') && sock.startsWith(w.daemon.home + '/') && (await Bun.file(sock).exists())) {
    const killed = Bun.spawn(['tmux', '-S', sock, 'kill-server'], { stdout: 'pipe', stderr: 'pipe' });
    log('   end of run: tmux kill-server on ' + sock + ' -> exit ' + (await killed.exited));
  } else log('   end of run: no tmux kill: ' + sock);
});
await w.stop();
process.exit(0);
