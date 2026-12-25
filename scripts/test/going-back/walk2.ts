/**
 * WALK 2 for topics (meleah, throwaway): writes while topics are OFF, on a COPY of a filled home, over two real builds.
 *   bun walk2.ts --old <old-root> --new <new-root> (--home <stopped home dir> | --tar <filled.tar> | --make) [--stand-s 180] [--only a,b]
 * Reads: asks.sqlite only while the daemon is STOPPED. Made-up values. Loopback. Stops only the daemons it started itself.
 * Steps: see /tmp/claude-1000/briefs/rebuild/c69/owner-1224/topics-plugin/walk2-plan-meleah.md
 */
import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { board, type Ctx } from './boardrows.ts';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const OLD = resolve(arg('old') ?? '');
const NEW = resolve(arg('new') ?? '');
if (arg('old') === undefined || arg('new') === undefined) throw new Error('usage: walk2.ts --old <root> --new <root> (--home <dir> | --tar <file> | --make)');
const STAND_S = Number(arg('stand-s') ?? 180);
const OUT = arg('out') ?? join(tmpdir(), `walk2-out-${Date.now()}`);

const STAMP = '2026-12-25T00:00:00.000Z';

const results: { name: string; ok: boolean | 'not-yet' | 'not-proved'; detail: string }[] = [];
const check = (name: string, ok: boolean | 'not-yet' | 'not-proved', detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : String(ok).toUpperCase()}  ${name}${ok === true ? '' : `  ${detail.slice(0, 400)}`}`);
};
const log = (line: string): void => console.log(`# ${new Date().toISOString()} ${line}`);

// ─── the work folder and the home ──────────────────────────────────────────────────────────────────────────
const root = await mkdtemp(join(tmpdir(), 'fy-walk2-'));
let home = join(root, 'fy-home');
const userHome = join(root, 'user-home');
await mkdir(userHome, { recursive: true });
await mkdir(OUT, { recursive: true });

const base = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: userHome,
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  LANG: 'C.UTF-8',
  FY_MODEL_CATALOG: 'off',
  FY_LOCAL_MODELS: 'off',
  FY_RELAY_DIRECTORY_ORIGIN: 'off',
  FY_UPDATE_CHECK: 'off',
  FYD_BACKGROUND_DELAY_SECONDS: arg('bg-delay') ?? '3600',
};

interface Running { readonly root: string; readonly url: string; readonly admin: string; readonly pid: number; stop(): Promise<void>; log(): string }

/** Starts a build over `home` exactly as going-back.ts does (testDaemon of that tree); the pid is OURS, stop() ends only it. */
async function boot(tree: string, atHome: string): Promise<Running> {
  const { testDaemon } = await import(join(tree, 'packages/core/kernel/testing/test-daemon.ts'));
  const launch = testDaemon(join(tree, 'packages/core/kernel/host/fyd.ts'));
  const child = Bun.spawn({ cmd: [...launch.cmd], cwd: tree, env: { ...base, ...launch.env, FY_HOME: atHome, FY_PORT: '0' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const lines: string[] = [];
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      lines.push(text);
      if (/\bfyd \S+ ready \(/u.test(text)) ready = true;
    }
  };
  void pump(child.stderr as ReadableStream<Uint8Array>);
  void pump(child.stdout as ReadableStream<Uint8Array>);
  const until = Date.now() + 120_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`fyd (${tree}) exited ${String(child.exitCode)}: ${lines.join('').slice(-2000)}`);
    await Bun.sleep(50);
  }
  if (!ready) throw new Error(`fyd (${tree}) was not ready: ${lines.join('').slice(-2000)}`);
  const run = JSON.parse(await readFile(join(atHome, 'run/daemon.json'), 'utf8')) as { port: number };
  const admin = (await readFile(join(atHome, 'state/gate/admin-token'), 'utf8')).trim();
  const up: Running = {
    root: tree, url: `http://127.0.0.1:${String(run.port)}`, admin, pid: child.pid,
    log: () => lines.join(''),
    async stop() { child.kill('SIGTERM'); await Promise.race([child.exited, Bun.sleep(20_000)]); if (child.exitCode === null) child.kill('SIGKILL'); await Bun.sleep(300); },
  };
  await showPlugins(up, tree);
  return up;
}
let lastPlugins = { board: '', agenda: '', topics: '' };
/** board, agenda and topics from the plugin list, at EVERY start (jamila): which of the three really run. */
async function showPlugins(d: Running, tree: string): Promise<void> {
  const r = await call(d, 'GET', '/v1/plugins');
  const pick = (id: string): string => { const m = JSON.stringify(r.json ?? r.text).match(new RegExp(`\\{"id":"${id}"[^{}]*\\}`, 'u')); return m === null ? 'absent' : /"on":true/u.test(m[0]) ? 'ON' : 'OFF'; };
  const st = await call(d, 'GET', '/v1/config/status');
  const pending = JSON.stringify(st.json?.pending ?? st.text).slice(0, 200);
  console.log(`# PLUGINS at this start (${tree === OLD ? 'OLD' : 'NEW'}): board=${pick('board')} agenda=${pick('agenda')} topics=${pick('topics')}; pending config: ${pending}`);
  lastPlugins = { board: pick('board'), agenda: pick('agenda'), topics: pick('topics') };
}

const call = async (d: Running, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; text: string; json: any }> => {
  const response = await fetch(`${d.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${d.admin}`, 'x-ferretry-client': 'cli', accept: 'application/json', 'x-fy-request-id': crypto.randomUUID(), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, text, json };
};
/** A call with a request id of OUR choosing (to send the same write twice). */
const callWithId = (d: Running, method: string, path: string, body: unknown, id: string) => call(d, method, path, body, { 'x-fy-request-id': id });

async function fy(d: Running, args: readonly string[], more: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn({ cmd: [process.execPath, join(d.root, 'packages/cli/bin/fy.ts'), ...args], cwd: d.root, env: { ...base, FY_HOME: home, FY_URL: d.url, ...more }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

// ─── the counts (read while the daemon is STOPPED) ───────────────────────────────────────────────────────────
type Counts = Record<string, number | string>;
function autonomyRowsFor(atHome: string, topic: string): number {
  const db = new Database(join(atHome, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return (db.query('SELECT topic_id AS t FROM ask_topic_autonomy_answers').all() as { t: unknown }[]).filter(r => String(r.t) === topic || `A${String(r.t)}` === topic).length;
  } finally { db.close(); }
}
function countsOf(atHome: string): Counts {
  const file = join(atHome, 'state/asks/asks.sqlite');
  const out: Counts = {};
  if (!existsSync(file)) return { missing: 1 };
  const db = new Database(file, { readonly: true });
  try {
    const n = (sql: string): number => (db.query(sql).get() as { c: number }).c;
    for (const table of ['asks', 'ask_objects', 'ask_versions', 'ask_acts', 'ask_requests', 'raise_keys', 'ask_messages', 'ask_topic_autonomy_answers'])
      out[table] = n(`SELECT count(*) AS c FROM ${table}`);
    for (const row of db.query("SELECT kind, state, count(*) AS c FROM asks GROUP BY kind, state ORDER BY kind, state").all() as { kind: string; state: string; c: number }[])
      out[`asks:${row.kind}:${row.state}`] = row.c;
    out['agenda-items-own-topic'] = n("SELECT count(*) AS c FROM ask_objects o JOIN asks a ON a.id = o.ask_id WHERE a.kind = 'agenda' AND o.topic_id = a.id");
    const hash = createHash('sha256');
    for (const row of db.query("SELECT a.id AS id, o.body_json AS b FROM asks a JOIN ask_objects o ON o.ask_id = a.id WHERE a.kind = 'topic' ORDER BY a.id").all() as { id: number; b: string }[]) hash.update(`${row.id}:${row.b}\n`);
    out['topic-bodies-sha'] = hash.digest('hex').slice(0, 16);
    out['acts-no-answer-row'] = n("SELECT count(*) AS c FROM ask_acts a WHERE a.raise_key LIKE 'board.autonomy:%' AND NOT EXISTS (SELECT 1 FROM ask_topic_autonomy_answers t WHERE t.answer_id = a.answer_id)");
  } finally { db.close(); }
  return out;
}
const table: { stop: string; at: string; counts: Counts; stoodS: number }[] = [];
const sameCounts = (a: Counts, b: Counts, ignore: string[] = []): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !ignore.includes(k) && a[k] !== b[k]);

/** Stand the daemon for `STAND_S` seconds (the retention ticks each minute), stop it, read the tables: ONE column of the table. */
async function standAndRead(d: Running, label: string): Promise<Counts> {
  log(`${label}: the daemon stands ${STAND_S} s`);
  await Bun.sleep(STAND_S * 1000);
  await d.stop();
  const counts = countsOf(home);
  table.push({ stop: label, at: new Date().toISOString(), counts, stoodS: STAND_S });
  return counts;
}

/** Turns a plugin on or off as the owner does it (POST /v1/plugins/switch, confirm a held edit), then restarts the SAME build. Returns the new daemon. */
let refusedOff = false;
async function switchPlugin(d: Running, tree: string, id: string, to: 'on' | 'off'): Promise<Running> {
  const sw = await call(d, 'POST', '/v1/plugins/switch', { id, to, withDependents: true });
  if (sw.json?.code === 'plugin_off_not_yet') refusedOff = true;
  log(`switch ${id} ${to}: ${sw.status} ${sw.text.slice(0, 300)}`);
  if (sw.json?.outcome === 'pending') {
    const status = await call(d, 'GET', '/v1/config/status');
    const etag = (status.json?.pending ?? []).find((p: { path: string }) => p.path === 'plugins.yaml')?.etag;
    const confirmed = await call(d, 'POST', '/v1/config/confirm', { path: 'plugins.yaml', etag });
    log(`confirm the held plugins.yaml edit: ${confirmed.status} ${confirmed.text.slice(0, 200)}`);
  }
  await d.stop();
  return await boot(tree, home);
}
/** `fy agenda all` the real verb, run INSIDE the lead ferret (it prints the items that ferret raised, each with its topic). */
async function agendaAllIds(d: Running): Promise<{ ok: boolean; ids: Set<string>; detail: string }> {
  const ft = await ferretToken();
  const run = await fy(d, ['agenda', 'all'], { FY_SESSION_ID: 'lead1', ...(ft === '' ? {} : { FY_SESSION_TOKEN: ft }) });
  const ids = new Set<string>([...(run.out.match(/\bA\d+\b/gu) ?? [])]);
  return { ok: run.code === 0, ids, detail: (run.err + run.out).slice(0, 300) };
}
let ferretAuth: Record<string, string> = {};
const bctx = (d: Running): Ctx => ({ call: (m, p, b, h) => call(d, m, p, b, h), asFerret: ferretAuth, get ids() { return made; }, log });
/** castiel: how long does the real verb `fy agenda all` take on the filled home (the hook gives it 2.5 s)? 5 runs, ms, wall of the whole fy process. */
async function timeAgendaAll(d: Running, label: string): Promise<void> {
  const ft = await ferretToken();
  const ms: number[] = [];
  let bytes = 0; let ok = 0;
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    const run = await fy(d, ['agenda', 'all'], { FY_SESSION_ID: 'lead1', ...(ft === '' ? {} : { FY_SESSION_TOKEN: ft }) });
    ms.push(Math.round(performance.now() - t0));
    bytes = run.out.length; if (run.code === 0) ok += 1;
  }
  const sorted = [...ms].sort((a, b) => a - b);
  log(`TIMING fy agenda all, ${label}: runs ${ms.join(', ')} ms; min ${sorted[0]}, median ${sorted[2]}, max ${sorted[4]}; ${ok}/5 exit 0; page ${bytes} chars (the hook gives it 2500 ms)`);
}
const ferretToken = async (): Promise<string> => (existsSync(join(OUT, 'lead1-token')) ? (await readFile(join(OUT, 'lead1-token'), 'utf8')).trim() : '');
// ─── the plugins.yaml the owner edits ────────────────────────────────────────────────────────────────────────
async function setPlugin(id: string, to: 'on' | 'off'): Promise<void> {
  const file = join(home, 'config/plugins.yaml');
  const text = existsSync(file) ? await readFile(file, 'utf8') : 'work: on\n';
  const lines = text.split('\n').filter(l => l.trim() !== '');
  const has = lines.some(l => l.startsWith('plugins:'));
  const without = lines.filter(l => !new RegExp(`^\\s+${id}:\\s`).test(l));
  const out = has ? without.flatMap(l => (l.startsWith('plugins:') ? [l, `  ${id}: ${to}`] : [l])) : [...without, 'plugins:', `  ${id}: ${to}`];
  await writeFile(file, `${out.join('\n')}\n`);
}

// ─── the home ────────────────────────────────────────────────────────────────────────────────────────────────
async function prepareHome(): Promise<void> {
  const given = arg('home');
  const tar = arg('tar');
  if (given !== undefined) await cp(resolve(given), home, { recursive: true });
  else if (tar !== undefined) {
    await mkdir(home, { recursive: true });
    const proc = Bun.spawn({ cmd: ['tar', '-xf', resolve(tar), '-C', home, '--strip-components=1', 'fy-home'], stdout: 'pipe', stderr: 'pipe' });
    if ((await proc.exited) !== 0) throw new Error(`untar failed: ${await new Response(proc.stderr).text()}`);
  } else if (process.argv.includes('--make')) {
    await makeHome();
  } else throw new Error('name a home: --home <dir> | --tar <file> | --make');
  if (!process.argv.includes('--make')) {
    const token = `fys_${randomBytes(32).toString('base64url')}`;
    const file = join(home, 'state/ferrets/tokens.json');
    const doc = JSON.parse(await readFile(file, 'utf8')) as { tokens: { ferret: string; digest: string }[] };
    const lead = doc.tokens.find(t => t.ferret === 'lead1');
    if (lead === undefined) throw new Error('the filled home has no ferret lead1 (geary seeds it): ' + JSON.stringify(doc.tokens.map(t => t.ferret)));
    lead.digest = createHash('sha256').update(token).digest('hex');
    await writeFile(file, JSON.stringify(doc), { mode: 0o600 });
    await writeFile(join(OUT, 'lead1-token'), token);
    const idsFile = arg('ids') ?? join(dirname(resolve(arg('tar') ?? arg('home') ?? '.')), 'fill-ids.json');
    if (existsSync(idsFile)) {
      const f = JSON.parse(await readFile(idsFile, 'utf8')) as Record<string, unknown>;
      for (const k of ['T1', 'T4', 'T5', 'T4.question', 'T1.todo']) if (typeof f[k] === 'string') made[k === 'T1.todo' ? 'todo1' : k] = f[k] as string;
      log(`ids from ${idsFile}: ${JSON.stringify(Object.fromEntries(Object.entries(made).slice(0, 8)))}`);
    } else log(`NO ids file at ${idsFile}: T1, T4, T5 and T4.question must be given`);
  }
}

/** REHEARSAL home, filled by the OLD build through its own routes (small: T1 own, T3 empty, T4 no word, a few items). */
let made: Record<string, string> = {};
async function makeHome(): Promise<void> {
  for (const path of ['config', 'state/ferrets/lead1']) await mkdir(join(home, path), { recursive: true });
  await writeFile(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'walk2', createdAt: STAMP }));
  const token = `fys_${randomBytes(32).toString('base64url')}`;
  await writeFile(join(OUT, 'lead1-token'), token);
  const { FerretRecordSchema } = await import(join(NEW, 'packages/core/ferrets/contract/ids.ts'));
  const { FerretTokensSchema } = await import(join(NEW, 'packages/core/ferrets/contract/state.ts'));
  await writeFile(join(home, 'state/ferrets/lead1/ferret.json'), JSON.stringify(FerretRecordSchema.parse({ format: 1, id: 'lead1', name: 'lead1', role: 'lead', mode: 'interactive', harness: 'codex', runner: 'tmux', folder: root, state: 'starting', birth: 'person', createdAt: STAMP, stateAt: STAMP })));
  await writeFile(join(home, 'state/ferrets/tokens.json'), JSON.stringify(FerretTokensSchema.parse({ format: 1, tokens: [{ ferret: 'lead1', digest: createHash('sha256').update(token).digest('hex'), issuedAt: STAMP }] })), { mode: 0o600 });
  let d = await boot(OLD, home);
  log(`filling a rehearsal home with the OLD build ${OLD}: first work on, as the owner does it`);
  d = await switchPlugin(d, OLD, 'board', 'on');
  const topicBody = (title: string) => ({ topic: { title, premise: `Made-up topic: ${title}.`, context: '', tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: 'Frame first, roof second.' }] } });
  for (const [key, title] of [['T1', 'Garden shed rebuild'], ['T3', 'Empty topic'], ['T4', 'Topic with no word']] as const) {
    const t = await call(d, 'POST', '/v1/topics', topicBody(title), { authorization: `Bearer ${token}` });
    check(`fill: ${key} is made`, t.status === 200 && typeof t.json?.id === 'string', t.text);
    made[key] = t.json?.id as string;
  }
  // T1: the owner's word `own`, set on the topic itself
  const read = await call(d, 'GET', `/v1/topics/${made.T1}`);
  const put = await call(d, 'PUT', `/v1/topics/${made.T1}`, { etag: read.json?.etag, topic: { ...read.json?.topic, autonomy: 'own' } }, { 'x-fy-topic-owner-write': '1' });
  check('fill: T1 gets the word own (owner PUT)', put.status === 200, put.text);
  const item = (title: string, topic: string) => ({ item: { topic, title, type: 'todo', about: 'Made-up job list.', where: 'The base is level.', need: 'Tick the jobs as you finish them.', tabs: 'not-needed', steps: [{ id: 'level', text: 'Check the base is level' }, { id: 'brace', text: 'Fit the corner braces' }], after: 'Then the roof goes on.' } });
  for (const [key, topic] of [['todo1', made.T1], ['todo4', made.T4]] as const) {
    const c = await call(d, 'POST', '/v1/agendas', item(`Jobs of ${key}`, topic as string));
    check(`fill: item ${key} is made`, c.status === 200 && typeof c.json?.id === 'string', c.text);
    made[key] = c.json?.id as string;
  }
  {
    const t5 = await call(d, 'POST', '/v1/topics', topicBody('Tool wall plan'));
    made.T5 = t5.json?.id as string;
    const r5 = await call(d, 'GET', `/v1/topics/${made.T5}`);
    const p5 = await call(d, 'PUT', `/v1/topics/${made.T5}`, { etag: r5.json?.etag, topic: { ...r5.json?.topic, autonomy: 'own' } }, { 'x-fy-topic-owner-write': '1' });
    check('fill: T5 gets the word own on the topic itself (owner PUT, no question ever)', p5.status === 200, p5.text);
    ferretAuth = { authorization: `Bearer ${token}` };
    try { await board(bctx(d)).fillBoard(made.T4 as string); check('fill: T4 has two plans said yes to and its word question is OPEN', true); }
    catch (e) { check('fill: T4 has two plans said yes to and its word question is OPEN', false, String(e)); }
  }
  await d.stop();
  await writeFile(join(OUT, 'made.json'), JSON.stringify(made));
}

// ─── the walk ────────────────────────────────────────────────────────────────────────────────────────────────
try {
  await prepareHome();
  log(`FYD_BACKGROUND_DELAY_SECONDS = ${base.FYD_BACKGROUND_DELAY_SECONDS} (retention and archive jobs start after that many seconds; stands are ${STAND_S} s)`);
  const c0 = countsOf(home);
  table.push({ stop: '0 the home as copied', at: new Date().toISOString(), counts: c0, stoodS: 0 });
  made = existsSync(join(OUT, 'made.json')) ? { ...made, ...JSON.parse(await readFile(join(OUT, 'made.json'), 'utf8')) } : made;
  { const tk = await ferretToken(); ferretAuth = tk === '' ? {} : { authorization: `Bearer ${tk}` }; }
  const home2 = join(root, 'fy-home-row2');
  await cp(home, home2, { recursive: true });

  // 0b. Kirin's exact shape, read BEFORE the first start of the new build: work on in effect, the accepted set the OLD build wrote has NO topics
  {
    const accFile = join(home, 'state/kernel/plugins-accepted.json');
    const before = existsSync(accFile) ? await readFile(accFile, 'utf8') : '';
    const yamlBefore = existsSync(join(home, 'config/plugins.yaml')) ? (await readFile(join(home, 'config/plugins.yaml'), 'utf8')).replace(/\n/gu, ' | ') : '(absent)';
    check('0b BEFORE the first start of the new build: the accepted set (written by the OLD build) has NO topics, plugins.yaml says work on', before !== '' && !before.includes('"topics"') && /work:\s*on/u.test(yamlBefore), `accepted set ${before === '' ? 'absent' : `${(before.match(/"[a-z-]+",?/gu) ?? []).length} names, topics in it: ${before.includes('"topics"')}`}; plugins.yaml: ${yamlBefore}`);
  }
  // 1. NEW, topics ON: list, read T1, stand, stop
  let d = await boot(NEW, home);
  log(`NEW ${NEW} up, topics on`);
  check('1 FIRST START (Kirin shape: work on in effect, accepted set without topics): board, agenda AND topics are ON', lastPlugins.board === 'ON' && lastPlugins.agenda === 'ON' && lastPlugins.topics === 'ON', JSON.stringify(lastPlugins));
  {
    const acc = existsSync(join(home, 'state/kernel/plugins-accepted.json')) ? await readFile(join(home, 'state/kernel/plugins-accepted.json'), 'utf8') : '';
    log(`FIRST START: the accepted set has topics in it: ${acc.includes('"topics"')} (Kirin's has none); plugins.yaml: ${existsSync(join(home, 'config/plugins.yaml')) ? (await readFile(join(home, 'config/plugins.yaml'), 'utf8')).replace(/\n/gu, ' | ') : '(absent)'}`);
    const plugins = await call(d, 'GET', '/v1/plugins');
    const row = JSON.stringify(plugins.json ?? plugins.text).match(/\{"id":"topics"[^{}]*\}/u)?.[0] ?? '(no topics entry)';
    log(`FIRST START: GET /v1/plugins ${plugins.status}: ${row}`);
    const lines = d.log().split('\n').filter(l => /topics|accepted|plugins\.yaml/iu.test(l)).slice(0, 8);
    for (const l of lines) log(`FIRST START log: ${l.slice(0, 260)}`);
    for (const l of d.log().split('\n').filter(x => x.trim() !== '').slice(0, 40)) log(`FIRST START boot note: ${l.slice(0, 240)}`);
    const doctor = await fy(d, ['doctor']);
    for (const l of (doctor.out + doctor.err).split('\n').filter(x => x.trim() !== '').slice(0, 60)) log(`FIRST START doctor: ${l.slice(0, 240)}`);
    log(`FIRST START plugins.yaml: ${existsSync(join(home, 'config/plugins.yaml')) ? (await readFile(join(home, 'config/plugins.yaml'), 'utf8')).replace(/\n/gu, ' | ') : '(absent)'}`);
    const accepted = existsSync(join(home, 'state/kernel/plugins-accepted.json')) ? (await readFile(join(home, 'state/kernel/plugins-accepted.json'), 'utf8')) : '';
    log(`FIRST START accepted set: ${accepted === '' ? '(absent)' : `${(accepted.match(/"[a-z-]+",?/gu) ?? []).length} names, topics in it: ${accepted.includes('"topics"')}`}`);
  }
  await timeAgendaAll(d, 'NEW, topics ON, first start (the filled home)');
  const topics = await call(d, 'GET', '/v1/topics');
  check('1 new/on: lists the topics', topics.status === 200, topics.text);
  let t1 = await call(d, 'GET', `/v1/topics/${made.T1 ?? 'A1'}`);
  let tries = 1;
  while (t1.status === 404 && tries < 8) { await Bun.sleep(1000); t1 = await call(d, 'GET', `/v1/topics/${made.T1 ?? 'A1'}`); tries += 1; }
  check('1 new/on: T1 reads and shows the word own (the first answer after ready)', t1.status === 200 && t1.json?.topic?.autonomy === 'own', t1.text.slice(0, 300));
  if (tries > 1) log(`FINDING: the topic read answered 404 for ${tries - 1} s after the ready line, then ${t1.status}`);
  const c1 = await standAndRead(d, '1 new, topics on');
  const diff1 = sameCounts(c0, c1);
  check('1 new/on: counts equal the copy (nothing started by itself)', diff1.length === 0, `differ: ${diff1.join(', ')}`);

  // 2. topics OFF (as the owner does it: the switch route, the confirm, a restart)
  d = await boot(NEW, home);
  const rid2 = crypto.randomUUID();
  const raiseBody = (title: string) => ({ item: { title, topic: made.T1 ?? 'A1', type: 'todo', about: 'Made-up job.', where: 'The shed is open.', need: 'Tick when done.', tabs: 'not-needed', after: 'Then the roof boards are ordered.', steps: [{ id: 'l', text: 'Bring the ladder' }] } });
  const raisedOn = await call(d, 'POST', '/v1/agendas', raiseBody('Request raised with topics ON'), { 'x-fy-request-id': rid2 });
  check('2 (topics ON, before the switch) a request id raised on T1 is made', raisedOn.status === 200, raisedOn.text.slice(0, 200));
  const bd0 = board(bctx(d));
  let controlOk: boolean | 'not-yet' = 'not-yet';
  let controlWhy = 'no T1 in the home';
  if (made.T1 !== undefined) {
    try {
      const tk = await bd0.plannedTask('control.T1', 'Add the shed door hinges', made.T1);
      const pl = await bd0.planOf(tk);
      controlOk = pl.state === 'approved'; controlWhy = `state ${pl.state} approver ${pl.approver} ${pl.reasons}`;
    } catch (e) { controlOk = false; controlWhy = String(e); }
  }
  check('3b CONTROL (topics ON): a plan on T1 (own) does NOT ask Kirin (a job not about sign-in, money, deleting, going live)', controlOk, controlWhy);
  {
    const mk = await call(d, 'POST', '/v1/topics', { topic: { title: 'Tool wall plan (walk 2 copy)', premise: 'Made-up wall of tools, made by the ferret, word set by the owner on the topic itself.', context: '', tabs: [], pinned: [] } }, ferretAuth);
    if (mk.status === 200) {
      const rd = await call(d, 'GET', `/v1/topics/${mk.json.id}`);
      const pt = await call(d, 'PUT', `/v1/topics/${mk.json.id}`, { etag: rd.json?.etag, topic: { ...rd.json?.topic, autonomy: 'own' } }, { 'x-fy-topic-owner-write': '1' });
      check('2 (topics ON) T5x: a topic lead1 leads gets the word own from the owner on the topic itself', pt.status === 200, pt.text.slice(0, 200));
      made.T5x = mk.json.id as string;
    } else check('2 (topics ON) T5x is made', false, mk.text.slice(0, 200));
  }
  const questionsBefore = new Set<string>();
  for (const t of [made.T1, made.T5x]) if (t !== undefined) for (const x of await bd0.titlesOn(t)) if (/How should this topic run/iu.test(x)) questionsBefore.add(x);
  log(`word questions that already stood before the switch off: ${[...questionsBefore].join(', ') || 'none'}`);
  const newQuestionOn = async (bd: ReturnType<typeof board>, topic: string): Promise<string | undefined> => (await bd.titlesOn(topic)).find(x => /How should this topic run/iu.test(x) && !questionsBefore.has(x));
  const t5before = made.T5x === undefined ? undefined : (await call(d, 'GET', `/v1/topics/${made.T5x}`)).json?.etag as string | undefined;
  d = await switchPlugin(d, NEW, 'topics', 'off');
  log('NEW up, topics OFF');
  if (refusedOff) check('2 new: the switch refuses OFF in one sentence until step 7 (jamila: Topics cannot be switched off yet)', true);
  const off = await call(d, 'GET', '/v1/topics');
  check('2 new/off: the topic list is refused in a sentence while off (not a crash, not the list)', refusedOff ? 'not-yet' : off.status !== 200 && off.text.length > 0 && off.text.length < 600, `${off.status} ${off.text.slice(0, 200)}`);
  const gate = await call(d, 'GET', `/v1/topics/${made.T1 ?? 'A1'}`);
  check('2 new/off: T1 reads as no word (a stored own counts as ask: data rule 9)', refusedOff ? 'not-yet' : gate.status !== 200 || gate.json?.topic?.autonomy !== 'own', `${gate.status} ${gate.text.slice(0, 200)}`);
  const all = await agendaAllIds(d);
  check('2 new/off: what fy agenda all reads still answers (trap 8; CUT step 6a)', all.ok ? true : (process.argv.includes('--rehearse') ? 'not-yet' : false), all.detail);

  // 3. the writes while off
  //    3d a new item with no topic; 3e a rewrite of T1's to-do (the tick stays); 3f the same request twice; 3g fy agenda all
  const newItem = { item: { title: 'Fetch the ladder', type: 'todo', about: 'Made-up job written while topics are off.', where: 'The shed is open.', need: 'Tick when done.', tabs: 'not-needed', steps: [{ id: 'ladder', text: 'Bring the ladder' }], after: 'Then the roof.' } };
  const rid = crypto.randomUUID();
  const onT1 = { item: { ...newItem.item, topic: made.T1 ?? 'A1', title: 'Fetch the ladder (on T1)' } };
  const ft = await ferretToken();
  const asFerret = ft === '' ? {} : { authorization: `Bearer ${ft}` };
  const w0 = await call(d, 'POST', '/v1/agendas', onT1);
  check('3d off (control): an item NAMING T1 is made while off', w0.status === 200 && typeof w0.json?.id === 'string', `${w0.status} ${w0.text.slice(0, 300)}`);
  const w1 = await call(d, 'POST', '/v1/agendas', newItem, { ...asFerret, 'x-fy-request-id': rid });
  check('3d off: a new item with no topic is made (CUT step 4)', w1.status === 200 ? true : 'not-yet', `${w1.status} ${w1.text.slice(0, 300)}`);
  const w2 = await call(d, 'POST', '/v1/agendas', newItem, { ...asFerret, 'x-fy-request-id': rid });
  check('3f off: the same write with the same request id answers the same item (one item, not two)', w1.status !== 200 ? 'not-yet' : w2.status === 200 && w2.json?.id === w1.json?.id, `${w2.status} ${w2.text.slice(0, 300)}`);
  if (typeof w1.json?.id === 'string') {
    const read = await call(d, 'GET', `/v1/agendas/${w1.json.id}`);
    check('3d off: the new item reads, its topic is its own id (never empty)', read.status === 200, read.text.slice(0, 300));
    made.newItem = w1.json.id as string;
  } else if (typeof w0.json?.id === 'string') { made.newItem = w0.json.id as string; made.newItemByAdmin = 'yes'; }
  if (made.todo1 !== undefined) {
    const read = await call(d, 'GET', `/v1/agendas/${made.todo1}`);
    const tick = await call(d, 'PUT', `/v1/agendas/${made.todo1}/ticks`, { round: 1, step: 'level', text: (read.json?.page?.steps ?? []).find((s: { id: string }) => s.id === 'level')?.text ?? 'Check the base is level', done: true });
    check('3e off: a tick on T1\'s to-do is taken while off', tick.status === 200, tick.text.slice(0, 200));
    const cur = await call(d, 'GET', `/v1/agendas/${made.todo1}`);
    const rewritten = await call(d, 'PUT', `/v1/agendas/${made.todo1}`, { etag: cur.json?.etag, item: { ...(cur.json?.item ?? {}), topic: made.T1, title: 'Jobs of todo1, reworded', type: 'todo', about: 'Made-up job list.', where: 'The base is level.', need: 'Tick the jobs as you finish them.', tabs: 'not-needed', steps: [{ id: 'level', text: 'Check the base is level' }, { id: 'brace', text: 'Fit the corner braces' }], after: 'Then the roof goes on.' }, stillTrue: ['step:level'] });
    check('3e off: a rewrite of T1\'s to-do is accepted while off', rewritten.status === 200, `${rewritten.status} ${rewritten.text.slice(0, 300)}`);
    const after = await call(d, 'GET', `/v1/agendas/${made.todo1}`);
    check('3e off: the tick STAYS after the rewrite', Object.keys(after.json?.page?.ticks?.done ?? {}).length === 1, after.text.slice(0, 300));
  }
  check('3a off: a merge of T1\'s pull request asks', 'not-proved', 'no GitHub watch in the sandbox; proved by merge-grant-real-stores (castiel)');
  const bd1 = board(bctx(d));
  const autonomyRowsBefore = countsOf(home).ask_topic_autonomy_answers;
  let waitTask: string | undefined;
  let waitTask2: string | undefined;
  if (made.T1 !== undefined) {
    try {
      const tk = await bd1.plannedTask('off.T1', 'Fit the shed door latch', made.T1);
      const pl = await bd1.planOf(tk);
      check('3b off: a plan on T1 ASKS the owner while topics are off (a stored own counts as ask)', pl.state === 'waiting-owner', `state ${pl.state} approver ${pl.approver} ${pl.reasons}`);
      const yes = await bd1.approve(tk);
      const after = await bd1.planOf(tk);
      check('3c off: the owners yes to that plan is taken while off (approved, no refusal)', yes.status === 200 && after.state === 'approved', `${yes.status} ${yes.text.slice(0, 200)} / state ${after.state}`);
      waitTask = await bd1.plannedTask('wait.T1', 'Sand the shed door', made.T1);
      const w = await bd1.planOf(waitTask);
      check('3c off: a second plan stays WAITING for the owner (left open for step 5)', w.state === 'waiting-owner', `state ${w.state}`);
      waitTask2 = await bd1.plannedTask('wait2.T1', 'Stain the shed door', made.T1);
      check('3c off: a third plan also waits (the lead will approve this one in step 5)', (await bd1.planOf(waitTask2)).state === 'waiting-owner');
      check('3c off: no "How should this topic run?" question on T1', (await newQuestionOn(bd1, made.T1)) === undefined, String(await newQuestionOn(bd1, made.T1)));
    } catch (e) { check('3b/3c off: plans on T1', false, String(e)); }
  } else check('3b/3c off: plans on T1', 'not-yet', 'no T1');
  if (made.T5x !== undefined) {
    try {
      const t = [await bd1.plannedTask('off.T5a', 'Hang the saw rack', made.T5x), await bd1.plannedTask('off.T5b', 'Mount the hammer rail', made.T5x)];
      const yes = [await bd1.approve(t[0] as string), await bd1.approve(t[1] as string)];
      check('ROW 1 (T5, word set on the topic itself, topics off): the owners yes to two plans is taken, no throw, no lost press', yes.every(y => y.status === 200), yes.map(y => `${y.status} ${y.text.slice(0, 150)}`).join(' | '));
      await Bun.sleep(3000);
      check('ROW 1: Board does NOT ask "How should this topic run?" on T5 while off', (await newQuestionOn(bd1, made.T5x as string)) === undefined, String(await newQuestionOn(bd1, made.T5x as string)));
      check('ROW 1: no word applied (ask_topic_autonomy_answers unchanged)', countsOf(home).ask_topic_autonomy_answers === autonomyRowsBefore, `${String(autonomyRowsBefore)} -> ${String(countsOf(home).ask_topic_autonomy_answers)}`);
    } catch (e) { check('ROW 1: two plans on T5 while off', false, String(e)); }
  } else check('ROW 1: two plans on T5x while off', 'not-yet', 'T5x was not made');
  const rid3 = crypto.randomUUID();
  const resentOff = await call(d, 'POST', '/v1/agendas', raiseBody('Request raised with topics ON'), { 'x-fy-request-id': rid2 });
  check('3f off (raised ON, sent again while OFF): one item, the same id', raisedOn.status === 200 && resentOff.status === 200 && resentOff.json?.id === raisedOn.json?.id, `${resentOff.status} ${resentOff.text.slice(0, 200)}`);
  const raisedOff = await call(d, 'POST', '/v1/agendas', raiseBody('Request raised with topics OFF'), { 'x-fy-request-id': rid3 });
  check('3f off: a request id raised while off is made', raisedOff.status === 200, raisedOff.text.slice(0, 200));
  const all2 = await agendaAllIds(d);
  const t1page = await call(d, 'GET', `/v1/agendas?topic=${made.T1 ?? 'A1'}`);
  check('3g off: the item written on T1 while off is listed on T1\'s page (GET /v1/agendas?topic=T1)', t1page.status === 200 && (w0.json?.id === undefined || JSON.stringify(t1page.json).includes(w0.json.id)), `${t1page.status} ${t1page.text.slice(0, 200)}`);
  check('3g off: fy agenda all (inside the lead ferret) answers', all2.ok, all2.detail + [...all2.ids].join(' '));
  if (made.newItem !== undefined) check('3g off: it also lists the item with its OWN id (CUT step 6a)', all2.ids.has(made.newItem) ? true : 'not-yet', [...all2.ids].join(' '));
  const c4 = await standAndRead(d, '4 new, topics off, after the writes');
  log(`counts changed by the writes: ${sameCounts(c1, c4).map(k => `${k} ${String(c1[k])}->${String(c4[k])}`).join(', ')}`);

  // 5. topics ON again
  d = await boot(NEW, home);
  d = await switchPlugin(d, NEW, 'topics', 'on');
  log('NEW up, topics on again');
  const again = await call(d, 'GET', `/v1/topics/${made.T1 ?? 'A1'}`);
  check('5 new/on again: T1 is own again', again.status === 200 && again.json?.topic?.autonomy === 'own', again.text.slice(0, 300));
  if (made.newItem !== undefined) {
    const read = await call(d, 'GET', `/v1/agendas/${made.newItem}`);
    check('5 new/on again: the item written while off reads', read.status === 200, read.text.slice(0, 300));
    const all3 = await agendaAllIds(d);
    check('5 new/on again: what fy agenda all reads lists it (trap 7)', all3.ok && all3.ids.has(made.newItem) ? true : (made.newItemByAdmin === 'yes' ? 'not-yet' : false), all3.detail);
  }
  {
    const bd5 = board(bctx(d));
    const findQ = async (title: string): Promise<any> => {
      for (const st of ['open', 'closed']) {
        const list = await call(d, 'GET', `/v1/agendas?topic=${made.T1}&limit=100${st === 'closed' ? '&state=closed' : ''}`);
        for (const row of (list.json?.agendas ?? []) as { id: string; title: string }[]) if (row.title.includes(title)) return (await call(d, 'GET', `/v1/agendas/${row.id}`)).json;
      }
      return undefined;
    };
    const resentOn = await call(d, 'POST', '/v1/agendas', raiseBody('Request raised with topics OFF'), { 'x-fy-request-id': rid3 });
    check('3f (raised OFF, sent again with topics ON): one item, the same id', raisedOff.status === 200 && resentOn.status === 200 && resentOn.json?.id === raisedOff.json?.id, `${resentOn.status} ${resentOn.text.slice(0, 200)}`);
    if (waitTask !== undefined) {
      const w = await bd5.planOf(waitTask);
      const q = await findQ('Sand the shed door');
      check('STEP 5: switching topics on approved NOTHING by itself (the waiting plan is not approved, its question is still open)', w.state !== 'approved' && q?.state === 'open', `state ${w.state} approver ${w.approver}; question ${String(q?.id)} ${String(q?.state)} waiting ${String(q?.waiting)}; GET spec says agenda=${String(w.agenda)}; if it is approved this is a FIND: tell jamila at once`);
      if (waitTask2 !== undefined) {
        // maleigha / jamila: waiting-lead is the wanted word. (a) Kirin presses Approve on the open question: it counts. (b) the lead approves first: the question closes with a plain reason.
        const w2 = await bd5.planOf(waitTask2);
        const q2 = await findQ('Stain the shed door');
        check('STEP 5: the other waiting plan is also waiting-lead with its question open', w2.state === 'waiting-lead' && q2?.state === 'open', `state ${w2.state}; question ${String(q2?.id)} ${String(q2?.state)}`);
        const press = q === undefined ? { status: 0, text: 'no question' } : await call(d, 'POST', `/v1/agendas/${q.id}/answer`, { etag: q?.etag, reply: { type: 'choice', choice: 'approve' } });
        let afterPress = await bd5.planOf(waitTask);
        for (let i = 0; i < 20 && afterPress.state !== 'approved'; i += 1) { await Bun.sleep(1000); afterPress = await bd5.planOf(waitTask); }
        check('STEP 5 (a): Kirin presses Approve on the open question of a waiting-lead plan: it counts (the plan is approved)', press.status === 200 && afterPress.state === 'approved', `${press.status} ${press.text.slice(0, 150)}; state ${afterPress.state}`);
        const leadYes = await call(d, 'POST', `/v1/board/tasks/${waitTask2}/spec/approve`, {}, ferretAuth);
        const afterLead = await bd5.planOf(waitTask2);
        const q2after = await findQ('Stain the shed door');
        check('STEP 5 (b): the lead approves first: the plan is approved and Kirin\'s question closes by itself (never a question that stands and does nothing)', leadYes.status === 200 && afterLead.state === 'approved' && q2after !== undefined && q2after.state !== 'open', `${leadYes.status} ${leadYes.text.slice(0, 150)}; state ${afterLead.state}; question ${String(q2after?.state)} ${JSON.stringify(q2after?.agenda?.rounds?.at(-1)?.closedBecause ?? q2after?.closed ?? q2after?.note ?? '').slice(0, 200)}`);
        log(`STEP 5 (b) the closed question, whole: ${JSON.stringify(q2after ?? 'not found').slice(0, 700)}`);
        log(`STEP 5 the question of the plan Kirin pressed (a), after: ${JSON.stringify(await findQ('Sand the shed door') ?? 'not found').slice(0, 500)}`);
      }
      log(`STEP 5 note: the plan waiting while off was waiting-owner; after topics on it is ${w.state} (approver ${w.approver}); its question ${String(q?.id)} is ${String(q?.state)}, waiting on ${String(q?.waiting)}`);
    }
    if (made.T1 !== undefined) {
      try {
        const tk = await bd5.plannedTask('on.T1', 'Oil the shed door hinges', made.T1);
        const pl = await bd5.planOf(tk);
        check('STEP 5: a NEW plan on T1 with topics on goes by own (it does not ask)', pl.state === 'approved', `state ${pl.state} ${pl.reasons}`);
      } catch (e) { check('STEP 5: a NEW plan on T1 with topics on', false, String(e)); }
    }
    if (made.T5x !== undefined && t5before !== undefined) {
      const t5now = await call(d, 'GET', `/v1/topics/${made.T5x}`);
      check('STEP 5 / ROW 1: T5 is unchanged by the off period (same version, word own)', t5now.json?.etag === t5before && t5now.json?.topic?.autonomy === 'own', `${t5before} -> ${String(t5now.json?.etag)} ${String(t5now.json?.topic?.autonomy)}`);
      check('STEP 5 / ROW 1: still no word question on T5', (await newQuestionOn(bd5, made.T5x as string)) === undefined, String(await newQuestionOn(bd5, made.T5x as string)));
    }
  }
  await timeAgendaAll(d, 'NEW, topics ON again (after the off period and my writes)');
  const c5 = await standAndRead(d, '5 new, topics on again');
  log(`counts changed while standing on: ${sameCounts(c4, c5).join(', ') || 'none'}`);

  // 6. the OLD build over the same home
  d = await boot(OLD, home);
  log(`OLD ${OLD} up on the same home`);
  if (made.newItem !== undefined) {
    const read = await call(d, 'GET', `/v1/agendas/${made.newItem}`);
    check('6 old: reads the item written while topics were off (no "Anull" refusal)', read.status === 200, `${read.status} ${read.text.slice(0, 300)}`);
    const shown = await fy(d, ['topic', 'agenda', 'show', made.newItem, '--yaml']);
    check('6 old: show --yaml of it', shown.code === 0, shown.err + shown.out.slice(0, 200));
    // the OLD build's own way to rewrite an item with a page: show --yaml, edit the file, put --file (going-back.ts does the same)
    const yaml = await fy(d, ['topic', 'agenda', 'show', made.newItem, '--yaml']);
    const file = join(root, 'old-rewrite.yaml');
    await writeFile(file, yaml.out.replace(/^(\s*premise:\s*).*$/mu, '$1The old build rewrote this line.'));
    const put = await fy(d, ['topic', 'agenda', 'put', made.newItem, '--file', file]);
    const sentence = /item with a page/iu.test(put.out + put.err);
    check('6 old: a rewrite of an item with a page is done, or refused in ONE plain sentence (never "Anull", never a crash)', (put.code === 0 && !/no change/iu.test(put.out + put.err)) || sentence, put.err + put.out.slice(0, 300));
    const cur = await call(d, 'GET', `/v1/agendas/${made.newItem}`);
    let ans = await call(d, 'POST', `/v1/agendas/${made.newItem}/answer`, { etag: cur.json?.etag, reply: { type: 'form', values: { steps: ['Bring the ladder'] } } });
    if (ans.status === 400) ans = await call(d, 'POST', `/v1/agendas/${made.newItem}/answer`, { etag: cur.json?.etag, reply: { type: 'got-it' } });
    check('6 old: answers the item written while topics were off', ans.status === 200, `${ans.status} ${ans.text.slice(0, 300)}`);
    made.answeredByOld = 'yes';
  }
  {
    const again = await call(d, 'POST', '/v1/agendas', raiseBody('Request raised with topics OFF'), { 'x-fy-request-id': rid3 });
    log(`OLD build, the SAME request id raised while topics were off (ximena: known, not a fault, 'already used'): ${again.status} ${again.text.slice(0, 160)}`);
  }
  await timeAgendaAll(d, 'OLD build, same home');
  const c6 = await standAndRead(d, '6 old build');

  // 7. NEW again
  d = await boot(NEW, home);
  if (made.newItem !== undefined) {
    const read = await call(d, 'GET', `/v1/agendas/${made.newItem}`);
    check('7 new again: reads the item the old build answered (state answered, words kept)', read.status === 200 && read.json?.state === 'answered', read.text.slice(0, 300));
  }
  const c7 = await standAndRead(d, '7 new again');
  log(`counts changed by the old build: ${sameCounts(c5, c6).join(', ') || 'none'}; new again: ${sameCounts(c6, c7).join(', ') || 'none'}`);

  // ROW 2 (T4): a copy of its own. The OLD build with Board OFF records the owners press (ask_acts), applies nothing; then NEW with Board and topics ON.
  if (made.T4 !== undefined && made['T4.question'] !== undefined) {
    const q = made['T4.question'] as string;
    const baseRows = countsOf(home2).ask_topic_autonomy_answers as number;
    const baseActs = countsOf(home2)['acts-no-answer-row'] as number;
    log(`row 2 baseline in the copy: autonomy rows ${String(baseRows)} (for T4: ${String(autonomyRowsFor(home2, made.T4))}), acts without an answer row ${String(baseActs)}`);
    const stand = async (tree: string, label: string): Promise<Counts> => {
      const dd = await boot(tree, home2);
      await Bun.sleep(STAND_S * 1000);
      const topic = await call(dd, 'GET', `/v1/topics/${made.T4}`);
      await dd.stop();
      const cc = countsOf(home2);
      table.push({ stop: label, at: new Date().toISOString(), counts: cc, stoodS: STAND_S });
      log(`${label}: T4 ${String(topic.json?.etag)} word ${String(topic.json?.topic?.autonomy)}; autonomy rows ${String(cc.ask_topic_autonomy_answers)}; acts without an answer row ${String(cc['acts-no-answer-row'])}`);
      stand.last = topic.json;
      return cc;
    };
    stand.last = undefined as any;
    let r2 = await boot(OLD, home2);
    const etag0 = (await call(r2, 'GET', `/v1/topics/${made.T4}`)).json?.etag as string;
    const off = await call(r2, 'POST', '/v1/plugins/switch', { id: 'board', to: 'off', withDependents: true });
    log(`row 2: OLD, board off: ${off.status} ${off.text.slice(0, 160)}`);
    await r2.stop();
    r2 = await boot(OLD, home2);
    const read = await call(r2, 'GET', `/v1/agendas/${q}`);
    const press = await call(r2, 'POST', `/v1/agendas/${q}/answer`, { etag: read.json?.etag, reply: { type: 'choice', choice: 'own' } });
    await r2.stop();
    const cp0 = countsOf(home2);
    check('ROW 2: the owners press is recorded while Board is OFF (answered, ask_acts has it)', press.status === 200, `${press.status} ${press.text.slice(0, 200)}`);
    check('ROW 2: NO row for T4 in ask_topic_autonomy_answers yet (the word was not used); the press stands in ask_acts', autonomyRowsFor(home2, made.T4 as string) === 0 && cp0.ask_topic_autonomy_answers === baseRows && (cp0['acts-no-answer-row'] as number) === baseActs + 1, `rows for T4 ${String(autonomyRowsFor(home2, made.T4 as string))}; all rows ${String(cp0.ask_topic_autonomy_answers)} (baseline ${String(baseRows)}); acts without an answer row ${String(cp0['acts-no-answer-row'])} (baseline ${String(baseActs)})`);
    const on = await boot(OLD, home2);
    const onReply = await call(on, 'POST', '/v1/plugins/switch', { id: 'board', to: 'on', withNeeds: true });
    if (onReply.json?.outcome === 'pending') await call(on, 'POST', '/v1/config/confirm', { path: 'plugins.yaml', etag: onReply.json?.etag });
    await on.stop();
    const n1 = await stand(NEW, 'ROW 2: new, board and topics on (start 1)');
    const t4a = stand.last;
    check('ROW 2: the word is on T4 (own), applied ONCE: one row in the table', t4a?.topic?.autonomy === 'own' && autonomyRowsFor(home2, made.T4 as string) === 1 && n1.ask_topic_autonomy_answers === baseRows + 1, `word ${String(t4a?.topic?.autonomy)}; rows for T4 ${String(autonomyRowsFor(home2, made.T4 as string))}; all rows ${String(n1.ask_topic_autonomy_answers)} (baseline ${String(baseRows)})`);
    check('ROW 2: T4 version +1', typeof t4a?.etag === 'string' && t4a.etag !== etag0, `${etag0} -> ${String(t4a?.etag)}`);
    const n2 = await stand(NEW, 'ROW 2: new again (start 2)');
    check('ROW 2: after a second start nothing more (counts equal)', sameCounts(n1, n2, []).length === 0 && stand.last?.etag === t4a?.etag, sameCounts(n1, n2).join(', '));
  } else check('ROW 2: the press while Board is off, then the new build', 'not-yet', 'T4 or its question is not known (no ids file)');
} finally {
  await writeFile(join(OUT, 'table.json'), JSON.stringify({ old: OLD, new: NEW, table, results }, null, 1));
  console.log('\n| count | ' + table.map(t => t.stop).join(' | ') + ' |\n|---|' + table.map(() => '---').join('|') + '|');
  const keys = [...new Set(table.flatMap(t => Object.keys(t.counts)))];
  for (const k of keys) console.log(`| ${k} | ${table.map(t => String(t.counts[k] ?? '')).join(' | ')} |`);
  await rm(root, { recursive: true, force: true });
}
const failed = results.filter(r => r.ok === false);
console.log(`\n${results.filter(r => r.ok === true).length} passed, ${failed.length} failed, ${results.filter(r => r.ok === 'not-yet' || r.ok === 'not-proved').length} not run/proved`);
process.exit(failed.length === 0 ? 0 : 1);
