#!/usr/bin/env bun
// Update-test harness (scratch, task F13783). Commands:
//   prep                          make the world (folders, fake claude, git projects, synthetic host sign-in)
//   up <old|new1|new2> <tag>      start that release's fyd on the shared home (detached) and wait for ready
//   down <term|kill>              stop the recorded daemon with SIGTERM / SIGKILL
//   seed                          seed every kind of data through the daemon's own routes (daemon must be up, OLD)
//   inv <label> <tree>            inventory via READ routes + the plain file listing -> $UT_ROOT/inv/<label>.json|.tsv
//   diff <labelA> <labelB>        print the difference table
//   check <label> <tree>          secret use, paired device, fyd --check (appended to inv)
//   cycle <tree> <label> <prevLabel> <term|kill|none> [backup]   stop the running daemon, backup, start <tree>, inv, diff
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BIN,
  FAKE,
  HOME,
  INV,
  LOGS,
  PROJ,
  PROJ2,
  TREES,
  U,
  USER_HOME,
  type TreeKey,
  bunFor,
  call,
  envFor,
  fy,
  listFolder,
  prepWorld,
  run,
  say,
  sha,
  sha8,
  sleep,
  startDaemon,
  stopDaemon,
} from './lib.ts';

const trees = (key: string): TreeKey => {
  if (!/^[a-z0-9-]+$/u.test(key) || !existsSync(TREES[key] as string)) throw new Error(`no worktree for tree key '${key}' (expected ${TREES[key]}; make it with addtree.sh)`);
  return key;
};

interface Step {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
const steps: Step[] = [];
function record(name: string, ok: boolean, detail: string): void {
  steps.push({ name, ok, detail: detail.replaceAll(/\s+/gu, ' ').slice(0, 300) });
  say(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${detail.replaceAll(/\s+/gu, ' ').slice(0, 220)}`);
}
function viaFy(tree: TreeKey, name: string, args: string[], input?: string): string {
  const r = fy(tree, args, input);
  record(name, r.code === 0, `fy ${args.join(' ').slice(0, 90)} -> ${r.code}: ${r.out}${r.err.split('\n').filter(l => !/Duplicate|devDep|warn:|^\s*\d+ \||^\s*\^|package\.json/u.test(l)).join(' ')}`);
  return r.out;
}

// ---- seed -----------------------------------------------------------------------------------------------------------

async function seed(phase: string, tree: string): Promise<void> {
  const T: TreeKey = trees(tree);
  if (phase === '1') await seedOne(T);
  else if (phase === '2') await seedTwo(T);
  else await seedThree(T);
  say(`seed phase ${phase} finished: ${steps.filter(s => s.ok).length} ok, ${steps.filter(s => !s.ok).length} failed`);
  writeFileSync(join(LOGS, `seed-steps-${phase}.json`), JSON.stringify(steps, null, 1));
}

async function seedOne(T: TreeKey): Promise<void> {
  const health = await call('GET', '/v1/health');
  record('health', health.status === 200, health.text.slice(0, 200));

  // projects (two: the second gets renamed so it carries an alias in a release that has handles)
  const p1 = viaFy(T, 'project add 1', ['project', 'add', PROJ, '--name', 'Update Test One', '--json']);
  viaFy(T, 'project add 2', ['project', 'add', PROJ2, '--name', 'Second Project', '--json']);
  let projectId = '';
  try {
    projectId = (JSON.parse(p1.slice(p1.indexOf('{'))) as { project?: { id?: string } }).project?.id ?? '';
  } catch {
    /* read below */
  }
  viaFy(T, 'project list', ['project', 'list', '--json']);

  // security: unlock off at the machine (what `fy daemon security set unlockOnOpen false` does), so the paired device can read
  viaFy(T, 'security unlockOnOpen off', ['daemon', 'security', 'set', 'unlockOnOpen', 'false']);

  // secrets: one global, one for the sign-in, one project-scoped
  viaFy(T, 'secret set UT_SECRET_A', ['secret', 'set', 'UT_SECRET_A'], FAKE.A);
  viaFy(T, 'secret set UT_TALK', ['secret', 'set', 'UT_TALK'], FAKE.TALK);
  if (projectId !== '') viaFy(T, 'secret set UT_PROJ_SECRET (project)', ['secret', 'set', 'UT_PROJ_SECRET', '--project', projectId], FAKE.PROJ);
  viaFy(T, 'secret ls', ['secret', 'ls']);

  // logins: an environment login (names the secret) and the host's own sign-in imported in place
  viaFy(T, 'login add environment', ['login', 'add', 'claude-code', '--id', 'ut-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:UT_TALK}']);
  viaFy(T, 'runtime scan', ['runtime', 'scan']);
  viaFy(T, 'runtime link (host sign-in)', ['runtime', 'link', 'claude-code', '--yes']);
  viaFy(T, 'login ls', ['login', 'ls']);

  // components + profile + runtime
  viaFy(T, 'mcp add', ['mcp', 'add', 'ut-mcp', '--command', 'echo', '--arg', 'hello', '--yes']);
  viaFy(T, 'model-set add', ['model-set', 'add', 'ut-models', '--model', 'sonnet', '--default', 'sonnet', '--yes']);
  const instr = await call('GET', '/v1/config/file?path=instructions/ut-main.yaml');
  record('instructions file exists?', instr.status === 200, `${instr.status} ${instr.text.slice(0, 120)}`);
  const put = await call('PUT', '/v1/config/file', { path: 'instructions/ut-main.yaml', text: 'text: |\n  Update-test instructions. Be brief.\n', etag: instr.json?.etag ?? '' });
  record('instructions write', put.status === 200, put.text.slice(0, 200));
  viaFy(T, 'profile build', ['profile', 'build', 'ut-plain', '--layer', 'instructions/ut-main', '--yes']);
  viaFy(T, 'runtime add ut-rt', ['runtime', 'add', 'ut-rt', '--login', 'ut-env', '--profile', 'ut-plain', '--yes']);
  await confirmHeld();

  // settings files (through the daemon's own write route: checked, comments kept)
  for (const path of ['warden.yaml', 'lessons.yaml', 'limits.yaml']) {
    const cur = await call('GET', `/v1/config/file?path=${path}`);
    const written = await call('PUT', '/v1/config/file', { path, text: `${String(cur.json?.text ?? '')}# update-test marker\n`, etag: cur.json?.etag ?? '' });
    record(`config write ${path}`, written.status === 200, `${cur.status}/${written.status} ${written.text.slice(0, 120)}`);
  }
  // Work (Board + Agenda) on: a loosening, held until the owner confirms; the plugins start at boot, so the driver restarts the daemon
  const plug = await call('GET', '/v1/config/file?path=plugins.yaml');
  const wrote = await call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: `${String(plug.json?.text ?? '')}\nwork: on\n`, etag: plug.json?.etag ?? '' });
  record('plugins.yaml work: on', wrote.status === 200, `${plug.status}/${wrote.status} ${wrote.text.slice(0, 160)}`);
  await confirmHeld();
  const cfg = await call('GET', '/v1/config/status');
  record('config status', cfg.status === 200, JSON.stringify(cfg.json?.files?.map((f: { path: string }) => f.path)).slice(0, 500));
}

async function seedTwo(T: TreeKey): Promise<void> {
  viaFy(T, 'board on', ['board', 'on', '--project', 'Update Test One']);
  await confirmHeld();

  // chats: two interactive ferrets on the fake claude, messages in, assistant replies appended by "the harness"
  const ids: string[] = [];
  for (const [n, name] of [['one', 'ChatOne'], ['two', 'ChatTwo']] as const) {
    const started = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'ut-rt', name });
    record(`start ferret ${n}`, started.status === 201, started.text.slice(0, 200));
    if (started.json?.id !== undefined) ids.push(started.json.id as string);
  }
  for (const id of ids) {
    await waitIdle(id);
    for (const text of [`hello from the update test to ${id}`, 'second message: remember the number 42']) {
      viaFy(T, `send ${id.slice(-6)}`, ['send', id, text, '--wait']);
      await sleep(1500);
    }
  }
  appendReplies(ids);
  await sleep(2500);
  for (const id of ids) viaFy(T, `transcript ${id.slice(-6)}`, ['transcript', id, '--json', '--limit', '50']);

  // a terminal (cheap)
  if (ids[0] !== undefined) viaFy(T, 'terminal open', ['terminal', 'open', 'utterm', '--session', ids[0], '--', 'sh', '-c', 'echo terminal-seeded; sleep 3600']);

  // board tasks: lanes, a dependency, a PR link
  viaFy(T, 'task new 1', ['task', 'new', '--title', 'Card one', '--kind', 'feature', '--summary', 'first card', '--ask', 'make card one', '--ask-source', 'https://example.test/ut', '--assignee', ids[0] ?? '', '--project', 'Update Test One', '--pr', 'https://github.com/example/ut/pull/1', '--json']);
  viaFy(T, 'task note F1', ['task', 'note', 'F1', 'a seeded note']);
  viaFy(T, 'board', ['board', '--project', 'Update Test One', '--all', '--json']);

  // agenda: four kinds, one done (the item belongs to a ferret's session)
  const ses = ['--session', ids[0] ?? ''];
  const ag = (title: string, kind: string, extra: string[]): string =>
    viaFy(T, `agenda add ${kind}`, ['agenda', 'add', ...ses, `Update test ask: ${title}`, '--title', title, '--kind', kind, '--premise', 'seeded by the update test', '--context', 'no real work', '--json', ...extra]);
  const a1 = ag('Choose a colour', 'choice', ['--option', 'Red: warm', '--option', 'Blue: cool']);
  ag('Please review nothing', 'review', []);
  ag('A to-do item', 'todo', []);
  ag('A reply item', 'reply', []);
  const firstId = /\bA\d+\b/u.exec(a1)?.[0];
  if (firstId !== undefined) viaFy(T, 'agenda done', ['agenda', 'done', ...ses, firstId, '--reason', 'seeded done']);
  viaFy(T, 'agenda ls', ['agenda', 'ls', ...ses, '--json']);
  await confirmHeld();
}

async function seedThree(T: TreeKey): Promise<void> {
  const ps = fy(T, ['ps', '--json']);
  const ferret = /"id":\s*"([^"]+)"/u.exec(ps.out)?.[1] ?? '';
  const mk = (title: string, kind: string, extra: string[]): string =>
    viaFy(T, `task new ${title}`, ['task', 'new', '--title', title, '--kind', kind, '--summary', `${title} summary`, '--ask', `please do ${title} in a different way`, '--ask-source', 'https://example.test/ut', '--assignee', ferret, '--project', 'Update Test One', '--new', '--json', ...extra]);
  mk('Card two', 'bug', ['--depends-on', 'F1']);
  mk('Card three', 'chore', []);
  viaFy(T, 'task link C1', ['task', 'link', 'C1', '--branch', 'ut/branch-three']);
  viaFy(T, 'board', ['board', '--project', 'Update Test One', '--all', '--json']);
  // loops (rows in loops.sqlite) and a saved layout, the real way
  let projectId = '';
  try {
    projectId = (JSON.parse(fy(T, ['project', 'list', '--json']).out) as { id: string; name: string }[]).find(p => p.name === 'Update Test One')?.id ?? '';
  } catch {
    /* none */
  }
  viaFy(T, 'loop new (cron)', ['loop', 'new', '--from', 'review-rounds', '--project', projectId, '--runtime', 'ut-rt', '--title', 'UT cron loop', '--goal', 'keep the update test alive', '--brief', 'say hello', '--every', '0 3 * * *', '--tz', 'UTC', '--slug', 'ut-cron', '--json']);
  viaFy(T, 'loop new (event)', ['loop', 'new', '--from', 'babysit-pr', '--project', projectId, '--runtime', 'ut-rt', '--title', 'UT event loop', '--goal', 'react to a pr', '--brief', 'say hello again', '--event', 'pr.opened', '--slug', 'ut-event', '--json']);
  await confirmHeld();
  viaFy(T, 'loop list', ['loop', 'list']);
  viaFy(T, 'layout save', ['layout', 'save', 'ut-layout', '--json']);
  viaFy(T, 'layout list', ['layout', 'list', '--json']);
}

async function confirmHeld(): Promise<void> {
  const status = await call('GET', '/v1/config/status');
  for (const held of (status.json?.pending ?? []) as { path: string; etag: string }[]) {
    const confirmed = await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
    record(`confirm ${held.path}`, confirmed.status === 200, confirmed.text.slice(0, 120));
  }
}

async function waitIdle(id: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const f = await call('GET', `/v1/ferrets/${id}`);
    if (f.json?.state === 'idle') return;
    await sleep(500);
  }
  record(`ferret ${id.slice(-6)} reached idle`, false, 'timed out after 60 s');
}

/** The harness's own act: it writes assistant replies into the transcript the daemon proved for each ferret. */
function appendReplies(ids: string[]): void {
  const found = run(['find', USER_HOME, HOME, '-name', '*.jsonl', '-path', '*projects*'], {}).out.split('\n').filter(Boolean);
  say(`transcripts found: ${found.length}`);
  for (const file of found) {
    const body = readFileSync(file, 'utf8').trim().split('\n');
    const sid = /"sessionId":"([^"]+)"/u.exec(body[0] ?? '')?.[1];
    if (sid === undefined) continue;
    let n = 0;
    for (const line of body) {
      const parent = /"uuid":"([^"]+)"/u.exec(line)?.[1];
      const text = /"text":"([^"]*)"/u.exec(line)?.[1] ?? '';
      n += 1;
      const reply = {
        type: 'assistant',
        uuid: `ut-reply-${sid.slice(0, 8)}-${n}`,
        parentUuid: parent ?? null,
        sessionId: sid,
        timestamp: `2026-12-22T12:00:${String(10 + n).padStart(2, '0')}.000Z`,
        message: { role: 'assistant', model: 'fake', content: [{ type: 'text', text: `reply to: ${text}` }], stop_reason: 'end_turn' },
      };
      writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify(reply)}\n`);
    }
  }
  void ids;
}

// ---- inventory ----------------------------------------------------------------------------------------------------

type Inv = Record<string, { count: number | string; hash: string; note?: string }>;

async function inventory(label: string, tree: TreeKey): Promise<Inv> {
  const inv: Inv = {};
  const put = (kind: string, count: number | string, material: string, note?: string): void => {
    inv[kind] = { count, hash: sha8(material), ...(note === undefined ? {} : { note }) };
    try {
      mkdirSync(join(INV, `${label}.raw`), { recursive: true });
      writeFileSync(join(INV, `${label}.raw`, `${kind.replaceAll(/[^A-Za-z0-9._-]/gu, '_')}.txt`), material);
    } catch {
      /* raw copy is best effort */
    }
  };
  const health = await call('GET', '/v1/health');
  put('health.version', health.json?.version ?? '?', String(health.json?.version ?? ''), health.status === 200 ? 'status 200' : `status ${health.status}`);

  // config: every file by the daemon's READ route
  const status = await call('GET', '/v1/config/status');
  const files = ((status.json?.files ?? []) as { path: string }[]).map(f => f.path).sort();
  const parts: string[] = [];
  for (const path of files) {
    const f = await call('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
    const text = String(f.json?.text ?? '');
    inv[`config:${path}`] = { count: text.length, hash: sha8(text) };
    parts.push(`${path}:${sha(text)}`);
  }
  put('config.files', files.length, parts.join('\n'));
  put('config.pending', ((status.json?.pending ?? []) as unknown[]).length, JSON.stringify(status.json?.pending ?? []));
  put('config.issues', ((status.json?.issues ?? []) as unknown[]).length, JSON.stringify(status.json?.issues ?? []));

  const secrets = await call('GET', '/v1/secrets');
  const names = ((secrets.json?.secrets ?? secrets.json ?? []) as { name?: string }[]).map(s => s.name ?? '').sort();
  put('secrets.names', names.length, names.join(','), names.join(','));

  const ferrets = await call('GET', '/v1/ferrets');
  const list = ((ferrets.json?.ferrets ?? ferrets.json ?? []) as { id: string; name?: string; mode?: string; runtime?: string; folder?: string; state?: string }[]).filter(f => f.id !== undefined);
  put('ferrets', list.length, JSON.stringify(list.map(f => [f.id, f.name, f.mode, f.runtime, f.folder]).sort()), list.map(f => `${f.id.slice(-6)}:${f.state}`).join(' '));
  for (const f of list) {
    const t = fy(tree, ['transcript', f.id, '--json', '--limit', '200']);
    let rows = 0;
    let stable = t.out;
    try {
      const j = JSON.parse(t.out.slice(t.out.indexOf('{')));
      const r = (Object.values(j).filter(Array.isArray).sort((x, y) => y.length - x.length)[0] ?? []) as unknown[];
      rows = r.length;
      stable = JSON.stringify(r.map(row => (row !== null && typeof row === 'object' ? { ...(row as object), selectionBinding: undefined } : row)));
    } catch {
      /* hash the raw text */
    }
    put(`chat:${f.id.slice(-6)}`, rows, stable, t.code === 0 ? 'ok' : `fy exit ${t.code}`);
  }

  const fyJson = (kind: string, args: string[]): void => {
    const r = fy(tree, args);
    let count: number | string = r.code === 0 ? '?' : `exit ${r.code}`;
    try {
      const j = JSON.parse(r.out.slice(Math.min(...['{', '['].map(c => (r.out.indexOf(c) < 0 ? 1e9 : r.out.indexOf(c))))));
      const arr = Array.isArray(j) ? j : (Object.values(j).filter(Array.isArray).sort((x, y) => y.length - x.length)[0] as unknown[] | undefined);
      if (arr !== undefined) count = arr.length;
    } catch {
      /* count stays */
    }
    put(kind, count, r.out, r.code === 0 ? undefined : r.out.slice(0, 100));
  };
  fyJson('projects', ['project', 'list', '--json']);
  fyJson('board.all', ['board', '--project', 'Update Test One', '--all', '--state', 'all', '--json']);
  for (const id of ['F1', 'B1', 'C1']) {
    const t = fy(tree, ['task', 'show', id, '--yaml']);
    put(`task:${id}`, t.code, t.out.replaceAll(/^(revision|updatedAt|stateAt).*$/gmu, ''), t.code === 0 ? undefined : t.out.slice(0, 100));
  }
  const first = list[0]?.id ?? '';
  fyJson('agenda.open', ['agenda', 'ls', '--session', first, '--json']);
  {
    // `agenda ls` and `agenda history` answer with the same document: the open items in `items` and the done ones in `resolved`
    const r = fy(tree, ['agenda', 'history', '--session', first, '--json']);
    let resolved: unknown[] = [];
    let open: unknown[] = [];
    try {
      const doc = JSON.parse(r.out) as { items?: unknown[]; resolved?: unknown[] };
      resolved = doc.resolved ?? [];
      open = doc.items ?? [];
    } catch {
      /* none */
    }
    put('agenda.history (resolved items only)', resolved.length, JSON.stringify(resolved), r.code === 0 ? undefined : r.out.slice(0, 100));
    put('agenda.history (open items, same as ls)', open.length, JSON.stringify(open), r.code === 0 ? undefined : r.out.slice(0, 100));
  }
  {
    // `login ls --json` carries volatile fields (checked-at, usage): hash only the stable ones
    const r = fy(tree, ['login', 'ls', '--json']);
    let rows: unknown[] = [];
    try {
      rows = ((JSON.parse(r.out).logins ?? []) as { id: string; store: string; harness: string; status?: { word?: string } }[]).map(l => [l.id, l.store, l.harness, l.status?.word]);
    } catch {
      /* none */
    }
    put('logins', rows.length, JSON.stringify(rows), JSON.stringify(rows));
  }
  fyJson('runtimes', ['runtime', 'ls', '--json']);
  fyJson('devices', ['device', 'ls', '--json']);
  const audit = fy(tree, ['daemon', 'audit', '--json']);
  let records: { at?: string; event?: string; outcome?: string }[] = [];
  try {
    records = (JSON.parse(audit.out).records ?? []) as typeof records;
  } catch {
    /* none */
  }
  writeFileSync(join(INV, `${label}.audit.json`), JSON.stringify(records.map(r => `${r.at}|${r.event}|${r.outcome}`)));
  put('audit.records (compared as a subset, see below)', records.length, 'volatile', audit.code === 0 ? undefined : audit.out.slice(0, 100));

  writeFileSync(join(INV, `${label}.json`), JSON.stringify(inv, null, 1));
  // the second view: plain find + sha256 of the folder
  writeFileSync(join(INV, `${label}.tsv`), `${listFolder(HOME).join('\n')}\n`);
  say(`inventory ${label}: ${Object.keys(inv).length} rows; folder listing ${listFolder(HOME).length} entries`);
  return inv;
}

function printDiff(a: string, b: string): void {
  const A = JSON.parse(readFileSync(join(INV, `${a}.json`), 'utf8')) as Inv;
  const B = JSON.parse(readFileSync(join(INV, `${b}.json`), 'utf8')) as Inv;
  const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
  console.log(`\nINVENTORY DIFF ${a} -> ${b}`);
  console.log('kind | count before | count after | hash before | hash after | verdict');
  let changed = 0;
  for (const k of keys) {
    const x = A[k];
    const y = B[k];
    const same = x !== undefined && y !== undefined && x.hash === y.hash && String(x.count) === String(y.count);
    if (!same) changed += 1;
    console.log(`${k} | ${x?.count ?? '-'} | ${y?.count ?? '-'} | ${x?.hash ?? '-'} | ${y?.hash ?? '-'} | ${same ? 'same' : x === undefined ? 'NEW' : y === undefined ? 'MISSING' : 'CHANGED'}`);
  }
  console.log(`(${changed} of ${keys.length} rows differ)`);
  try {
    const au = JSON.parse(readFileSync(join(INV, `${a}.audit.json`), 'utf8')) as string[];
    const bu = new Set(JSON.parse(readFileSync(join(INV, `${b}.audit.json`), 'utf8')) as string[]);
    const lost = au.filter(r => !bu.has(r));
    console.log(`AUDIT: ${au.length} records before, ${bu.size} after; ${lost.length} of the old ones missing now${lost.length > 0 ? `: ${lost.slice(0, 5).join(' ; ')}` : ''}`);
  } catch (error) {
    console.log(`AUDIT compare skipped: ${(error as Error).message}`);
  }
  // the file view
  const rows = (l: string): Map<string, string> => new Map(readFileSync(join(INV, `${l}.tsv`), 'utf8').trim().split('\n').map(r => [r.split('\t')[0] ?? '', r]));
  const fa = rows(a);
  const fb = rows(b);
  console.log(`\nFILE VIEW ${a} -> ${b}`);
  for (const [p, r] of fb) if (!fa.has(p)) console.log(`NEW      ${r}`);
  for (const [p, r] of fa) if (!fb.has(p)) console.log(`MISSING  ${r}`);
  for (const [p, r] of fb) {
    const was = fa.get(p);
    if (was !== undefined && was !== r) console.log(`CHANGED  ${p}\n   was ${was.split('\t').slice(2).join(' ')}\n   now ${r.split('\t').slice(2).join(' ')}`);
  }
}

// ---- checks ---------------------------------------------------------------------------------------------------------

function checks(tree: TreeKey): void {
  const want = sha(FAKE.A);
  const r = fy(tree, ['secret', 'use', '--with', 'UT_SECRET_A', '--', 'sh', '-c', 'printf %s "$UT_SECRET_A" | sha256sum']);
  record('secret still works (value hash seen by the child)', r.out.includes(want), `exit ${r.code}; expected hash ${want.slice(0, 8)}..., output: ${r.out.slice(0, 90)}`);
  const t = fy(tree, ['secret', 'use', '--with', 'UT_TALK', '--', 'sh', '-c', 'printf %s "$UT_TALK" | sha256sum']);
  record('login secret UT_TALK works', t.out.includes(sha(FAKE.TALK)), `exit ${t.code}: ${t.out.slice(0, 90)}`);
  writeFileSync(join(LOGS, `check-${tree}-${Date.now()}.txt`), `${steps.map(s => `${s.ok ? 'OK' : 'FAIL'} ${s.name}: ${s.detail}`).join('\n')}\n`);
}

// ---- main -------------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const [cmd, a, b, c, d] = process.argv.slice(2);
  mkdirSync(LOGS, { recursive: true });
  mkdirSync(INV, { recursive: true });
  switch (cmd) {
    case 'prep':
      prepWorld();
      say('world ready');
      return;
    case 'up': {
      const started = await startDaemon(b ?? 'up', trees(a ?? ''));
      console.log(JSON.stringify(started));
      console.log(`---- first lines of the log (${started.log}) ----\n${readFileSync(started.log, 'utf8').split('\n').slice(0, 60).join('\n')}`);
      process.exit(started.ready ? 0 : 3);
    }
    case 'down':
      console.log(JSON.stringify(await stopDaemon(a === 'kill' ? 'SIGKILL' : 'SIGTERM')));
      return;
    case 'seed':
      await seed(a ?? '1', b ?? 'old');
      return;
    case 'inv': {
      await inventory(a ?? 'inv', trees(b ?? ''));
      return;
    }
    case 'wbprobe': {
      // The way back: what does the running (older) daemon do with each kind of act on a folder a newer release wrote?
      const tree = trees(a ?? 'old');
      const proj = join(HOME, 'state/projects/projects.json');
      const before = sha(readFileSync(proj));
      const show = (name: string, ok: boolean, detail: string): void => say(`WB ${ok ? 'allowed ' : 'REFUSED '} ${name}: ${detail.replaceAll(/\s+/gu, ' ').slice(0, 260)}`);
      const ferrets = await call('GET', '/v1/ferrets');
      const first = ((ferrets.json ?? []) as { id: string }[])[0]?.id ?? '';
      let r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'ut-rt', name: 'WbProbe' });
      show('start a new ferret', r.status === 201, `HTTP ${r.status} ${r.text}`);
      for (const [name, args] of [
        ['fy project list', ['project', 'list', '--json']],
        ['fy project add (a third folder)', ['project', 'add', PROJ2, '--name', 'Second Again']],
        ['fy board', ['board', '--project', 'Update Test One', '--all', '--json']],
        ['fy task new', ['task', 'new', '--title', 'Wb card', '--kind', 'chore', '--summary', 'wb', '--ask', 'wb probe ask', '--ask-source', 'https://example.test/wb', '--assignee', first, '--project', 'Update Test One', '--new']],
        ['fy agenda add', ['agenda', 'add', '--session', first, 'wb probe', '--title', 'Wb probe', '--kind', 'todo', '--premise', 'p', '--context', 'c']],
        ['fy secret set', ['secret', 'set', 'UT_WB_SECRET']],
        ['fy send to a live ferret', ['send', first, 'wb probe message']],
        ['fy transcript', ['transcript', first, '--json', '--limit', '5']],
        ['fy loop list', ['loop', 'list']],
        ['fy device ls', ['device', 'ls', '--json']],
        ['fy login ls', ['login', 'ls']],
        ['fy runtime ls', ['runtime', 'ls']],
      ] as const) {
        const out = fy(tree, [...args], name === 'fy secret set' ? 'fake-wb-secret' : undefined);
        show(name, out.code === 0, `exit ${out.code}: ${out.out}${out.err.split('\n').filter(l => !/Duplicate|devDep|warn:|^\s*\d+ \||^\s*\^|package\.json/u.test(l)).join(' ')}`);
      }
      const cfg = await call('GET', '/v1/config/status');
      show('config status', cfg.status === 200, `issues ${JSON.stringify(cfg.json?.issues ?? []).slice(0, 200)}`);
      const after = sha(readFileSync(proj));
      say(`WB projects.json bytes before the probes ${before.slice(0, 12)} after ${after.slice(0, 12)}: ${before === after ? 'IDENTICAL (kept)' : 'CHANGED'}`);
      return;
    }
    case 'killprep': {
      // OLD is running on a folder: open a terminal, put a ferret mid-turn, churn writes, then SIGKILL it (power loss) in the middle.
      const tree = trees(a ?? 'old');
      const started = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'ut-rt', name: 'KillOne' });
      say(`start KillOne: ${started.status}`);
      const id = String(started.json?.id ?? '');
      for (let i = 0; i < 100; i++) {
        if ((await call('GET', `/v1/ferrets/${id}`)).json?.state === 'idle') break;
        await sleep(500);
      }
      say(`terminal: ${fy(tree, ['terminal', 'open', 'killterm', '--session', id, '--', 'sh', '-c', 'echo terminal-alive; sleep 3600']).out.slice(0, 120)}`);
      writeFileSync(join(U, 'kill-ferret.txt'), id);
      const acked: string[] = [];
      const tasks: Promise<void>[] = [];
      let n = 0;
      const argv = (k: number): string[] => [bunFor(tree), join(TREES[tree], 'packages/cli/bin/fy.ts'), 'agenda', 'add', '--session', id, `kill churn ${k}`, '--title', `Kill churn ${k}`, '--kind', 'todo', '--premise', 'churn', '--context', 'churn'];
      const churn = (async () => {
        while (n < 60) {
          const k = n++;
          const child = Bun.spawn(argv(k), { cwd: PROJ, env: envFor(), stdout: 'ignore', stderr: 'ignore' });
          tasks.push(child.exited.then(code => { if (code === 0) acked.push(`Kill churn ${k}`); }));
          await sleep(120);
        }
      })();
      // a message mid-turn and a stop of the daemon in the middle of the burst
      void Bun.spawn([bunFor(tree), join(TREES[tree], 'packages/cli/bin/fy.ts'), 'send', id, 'mid-turn message before the power cut', '--now'], { cwd: PROJ, env: envFor(), stdout: 'ignore', stderr: 'ignore' });
      await sleep(2500);
      const killed = await stopDaemon('SIGKILL');
      say(`SIGKILL: ${JSON.stringify(killed)} after ${n} churn writes started`);
      await Promise.allSettled(tasks);
      void churn;
      writeFileSync(join(U, 'kill-acked.json'), JSON.stringify(acked));
      say(`writes acknowledged (exit 0) before the kill: ${acked.length} of ${n}`);
      return;
    }
    case 'killverify': {
      const tree = trees(a ?? 'new4');
      const acked = JSON.parse(readFileSync(join(U, 'kill-acked.json'), 'utf8')) as string[];
      const id = readFileSync(join(U, 'kill-ferret.txt'), 'utf8');
      const ls = fy(tree, ['agenda', 'ls', '--session', id, '--json']);
      const have = new Set(((JSON.parse(ls.out).items ?? []) as { subject?: string; title?: string }[]).flatMap(i => [i.subject ?? '', i.title ?? '']));
      const lost = acked.filter(t => ![...have].some(h => h.toLowerCase().includes(t.toLowerCase())));
      say(`KILL acknowledged writes ${acked.length}; present after the update ${acked.length - lost.length}; LOST ${lost.length}${lost.length > 0 ? `: ${lost.slice(0, 8).join(', ')}` : ''}`);
      say(`KILL terminals: ${fy(tree, ['terminal', 'list', '--session', id]).out.replaceAll(/\s+/gu, ' ').slice(0, 200)}`);
      const f = await call('GET', `/v1/ferrets/${id}`);
      say(`KILL the mid-turn ferret: state ${f.json?.state} cause ${JSON.stringify(f.json?.cause ?? null)}`);
      const t = fy(tree, ['transcript', id, '--json', '--limit', '50']);
      say(`KILL its transcript: ${t.code === 0 ? 'reads' : 'FAILS'}; the mid-turn text present: ${t.out.includes('mid-turn message') }`);
      return;
    }
    case 'report': {
      // report <snapshotFolderBeforeTheUpdate> <startIso>: the one table of every store, and every line that says a store is damaged
      const before = a ?? '';
      const startIso = b ?? '1970-01-01T00:00:00Z';
      const logPath = join(HOME, 'logs/fyd.log');
      const logText = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
      const allLines = logText.split('\n').filter(l => l.length > 0);
      const searched = allLines.filter(l => (/"at":"([^"]+)"/u.exec(l)?.[1] ?? '') >= startIso).length;
      console.log(`\nDAMAGE SEARCH read ${logPath}: ${allLines.length} lines in the file, ${searched} of them since ${startIso} searched (words: could not be opened, StoreDamaged, damaged, not built from this schema, too_old, lower_format, upgrade_failed, could not read)`);
      const bad = logText.split('\n').filter(l => (/"at":"([^"]+)"/u.exec(l)?.[1] ?? '') >= startIso && /(could not be opened|StoreDamaged|damaged|not built from this schema|too_old|lower_format|upgrade_failed|could not read)/iu.test(l));
      console.log(`\nSTORES REPORTED DAMAGED OR UNREADABLE IN THE BOOT LOG SINCE ${startIso}: ${new Set(bad.map(l => /"message":"([^"]{0,90})/u.exec(l)?.[1] ?? l.slice(0, 90))).size === 0 ? 'none' : ''}`);
      for (const m of new Set(bad.map(l => l.replace(/"at":"[^"]+",/u, '').slice(0, 330)))) console.log(`  ${m}`);
      const table = run([process.execPath, join(import.meta.dir, 'stores.ts'), '--compare', before, HOME], { env: { ...(process.env as Record<string, string>), UT_ALL: '1' } });
      console.log(`\nSTORE TABLE (${before} -> ${HOME})\n${table.out}${table.err}`);
      return;
    }
    case 'diff':
      printDiff(a ?? '', b ?? '');
      return;
    case 'check':
      checks(trees(a ?? ''));
      return;
    case 'cycle': {
      // cycle <tree> <label> <prevLabel> <term|kill|none> [backupName]
      const tree = trees(a ?? '');
      const label = b ?? 'x';
      if (d !== 'none') console.log(JSON.stringify({ stopped: await stopDaemon(d === 'kill' ? 'SIGKILL' : 'SIGTERM') }));
      const backup = process.argv[7];
      if (backup !== undefined) {
        const dest = join(U, `backup-${backup}`);
        if (existsSync(dest)) throw new Error(`${dest} exists already`);
        const copied = run(['cp', '-a', HOME, dest]);
        if (copied.code !== 0) throw new Error(`cp -a failed: ${copied.err}`);
        say(`backup of the folder at ${dest}`);
      }
      const chk = run([bunFor(tree), join(TREES[tree], 'packages/core/kernel/host/fyd.ts'), '--check'], { cwd: TREES[tree], env: envFor(), timeoutMs: 180_000 });
      console.log(`---- fyd --check of ${tree} on the stopped folder: exit ${chk.code} ----\n${chk.out}${chk.err}`);
      const startIso = new Date().toISOString();
      const started = await startDaemon(label, tree);
      console.log(JSON.stringify(started));
      await sleep(Number(process.env.UT_BOOTLOG_WAIT_MS ?? 8_000));
      const log = `${readFileSync(started.log, 'utf8')}\n${(existsSync(join(HOME, 'logs/fyd.log')) ? readFileSync(join(HOME, 'logs/fyd.log'), 'utf8') : '').split('\n').filter(l => (/"at":"([^"]+)"/u.exec(l)?.[1] ?? '') >= startIso && !l.includes('slow to read')).join('\n')}`;
      console.log(`---- boot log (${started.log}), warnings/errors/migration lines ----\n${log.split('\n').filter(l => /warn|error|fail|migrat|upgrad|refus|damag|recover|stale|lock/iu.test(l)).slice(0, 80).join('\n')}`);
      if (!started.ready) {
        console.log(`---- the daemon did NOT become ready; log tail ----\n${log.split('\n').slice(-40).join('\n')}`);
        process.exit(3);
      }
      await sleep(Number(process.env.UT_SETTLE_MS ?? 45_000));
      await inventory(label, tree);
      checks(tree);
      printDiff(c ?? '00-old', label);
      return;
    }
    default:
      console.log('usage: see the header of this file');
      process.exit(64);
  }
  void copyFileSync;
  void BIN;
  void PROJ;
  void PROJ2;
}
await main();
