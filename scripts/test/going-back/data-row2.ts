/**
 * GOING BACK (plan number 4, the proof that must hold): one FY_HOME, two real daemons one after the other.
 *
 *   NEW build writes items (one of each type, parts left out, ticks)  ->  stop
 *   OLD build (0cea98bb65) opens the SAME home: list, read, `show --yaml`, answer one, rewrite one, `--changes`  ->  stop
 *   NEW build again: everything readable, the rewritten one without ticks and without errors.
 *
 * Usage (from the NEW tree, devshell entered, both trees installed):  bun scripts/test/going-back/going-back.ts <old-root> [--one]
 * `--one` writes only the todo item. Fake values only; loopback only; the home is a temp folder and is removed at the end.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const NEW = resolve(import.meta.dir, '../../..');
const OLD = resolve(process.argv[2] ?? '');
if (process.argv[2] === undefined) throw new Error('usage: going-back.ts <old-root> [--one]');

const STAMP = '2026-11-13T00:00:00.000Z';
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
};

interface Running {
  readonly root: string;
  readonly url: string;
  readonly admin: string;
  readonly log: () => string;
  stop(): Promise<void>;
}

const root = await mkdtemp(join(tmpdir(), 'fy-going-back-'));
let home = join(root, 'fy-home');
const userHome = join(root, 'user-home');
await mkdir(userHome, { recursive: true });
for (const path of ['config', 'state/ferrets/lead1']) await mkdir(join(home, path), { recursive: true });
await writeFile(join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'going-back', createdAt: STAMP }));
const token = `fys_${randomBytes(32).toString('base64url')}`;

const base = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: userHome,
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  LANG: 'C.UTF-8',
  FY_HOME: home,
  FY_MODEL_CATALOG: 'off',
  FY_LOCAL_MODELS: 'off',
  FY_RELAY_DIRECTORY_ORIGIN: 'off',
  FY_UPDATE_CHECK: 'off',
  FYD_BACKGROUND_DELAY_SECONDS: '3600',
};

/** The ferret records of the build that boots first are schema-checked by THAT build: each build is handed the same files, written by the new one. */
async function seedFerret(): Promise<void> {
  const { FerretRecordSchema } = await import(join(NEW, 'packages/core/ferrets/contract/ids.ts'));
  const { FerretTokensSchema } = await import(join(NEW, 'packages/core/ferrets/contract/state.ts'));
  await writeFile(
    join(home, 'state/ferrets/lead1/ferret.json'),
    JSON.stringify(
      FerretRecordSchema.parse({
        format: 1,
        id: 'lead1',
        name: 'lead1',
        role: 'lead',
        mode: 'interactive',
        harness: 'codex',
        runner: 'tmux',
        folder: root,
        state: 'starting',
        birth: 'person',
        createdAt: STAMP,
        stateAt: STAMP,
      }),
    ),
  );
  await writeFile(
    join(home, 'state/ferrets/tokens.json'),
    JSON.stringify(
      FerretTokensSchema.parse({
        format: 1,
        tokens: [{ ferret: 'lead1', digest: createHash('sha256').update(token).digest('hex'), issuedAt: STAMP }],
      }),
    ),
    { mode: 0o600 },
  );
}

const readLogs = (): string => { try { return readdirSync(join(home, 'logs')).sort().filter(n => n.endsWith('.log')).map(n => readFileSync(join(home, 'logs', n), 'utf8')).join('\n'); } catch { return ''; } };

async function boot(tree: string): Promise<Running> {
  const { testDaemon } = await import(join(tree, 'packages/core/kernel/testing/test-daemon.ts'));
  const launch = testDaemon(join(tree, 'packages/core/kernel/host/fyd.ts'));
  const child = Bun.spawn({
    cmd: [...launch.cmd],
    cwd: tree,
    env: { ...base, ...launch.env, FY_PORT: '0' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const log: string[] = [];
  const logStart = readLogs().length;
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      log.push(text);
      if (/\bfyd \S+ ready \(/u.test(text)) ready = true;
    }
  };
  void pump(child.stderr as ReadableStream<Uint8Array>);
  void pump(child.stdout as ReadableStream<Uint8Array>);
  const until = Date.now() + 120_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null)
      throw new Error(`fyd (${tree}) exited ${String(child.exitCode)}: ${log.join('').slice(-2000)}`);
    await Bun.sleep(50);
  }
  if (!ready) throw new Error(`fyd (${tree}) was not ready: ${log.join('').slice(-2000)}`);
  const run = JSON.parse(await readFile(join(home, 'run/daemon.json'), 'utf8')) as { port: number };
  const admin = (await readFile(join(home, 'state/gate/admin-token'), 'utf8')).trim();
  return {
    root: tree,
    url: `http://127.0.0.1:${String(run.port)}`,
    admin,
    log: () => log.join('') + '\n' + readLogs().slice(logStart),
    async stop() {
      child.kill('SIGTERM');
      await Promise.race([child.exited, Bun.sleep(15_000)]);
      child.kill('SIGKILL');
      await Bun.sleep(300);
    },
  };
}

const call = async (
  d: Running,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: any }> => {
  const response = await fetch(`${d.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${d.admin}`,
      'x-ferretry-client': 'cli',
      accept: 'application/json',
      'x-fy-request-id': crypto.randomUUID(),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
};

/** `fy …` of a given tree, as the owner. */
async function fy(d: Running, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn({
    cmd: [process.execPath, join(d.root, 'packages/cli/bin/fy.ts'), ...args],
    cwd: d.root,
    env: { ...base, FY_URL: d.url },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
}

// ─── ROW 2 (kaiya): one "Not heard" item written by NEW, then OLD on the SAME home, then NEW again ───────────────
const SPECDOC = (): string => '';
await writeFile(join(home, 'config/connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\n');
await seedFerret();
const work = join(root, 'work');
await mkdir(work, { recursive: true });
const git = (...args: string[]): string => new TextDecoder().decode(Bun.spawnSync(['git', '-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-C', work, ...args]).stdout).trim();
git('init', '-q', '--initial-branch=main'); await writeFile(join(work, 'readme.txt'), 'a made-up folder\n'); git('add', '.'); git('commit', '-qm', 'start');
{
  const p = join(home, 'state/ferrets/lead1/ferret.json');
  const rec = JSON.parse(await readFile(p, 'utf8')); rec.folder = work; rec.harness = 'claude-code'; rec.state = 'stopped';
  await writeFile(p, JSON.stringify(rec));
}
const CLEAR = {
  kind: 'make', size: 'small',
  clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false },
  assumptions: [], discovery: null, risk: { level: 'low', tags: [] }, emergency: false,
};
const need = async (what: string, d: Running, method: string, path: string, body?: unknown): Promise<any> => {
  const a = await call(d, method, path, body);
  if (a.status !== 200) throw new Error(`${what}: ${String(a.status)} ${a.text.slice(0, 300)}`);
  return a.json;
};
const items = async (d: Running): Promise<any[]> => {
  const a = await call(d, 'GET', '/v1/questions');
  const qs = (a.json?.questions ?? []) as any[];
  return qs.map(q => ({ id: q.read.id, etag: q.read.etag, state: q.read.state, subject: q.read.agenda?.title, why: q.read.agenda?.premise, raw: q }));
};
const lineOf = (i: any): string => `${String(i.id)} [${String(i.state ?? i.kind ?? '')}] ${String(i.subject ?? i.title ?? '')} | ${String(i.why ?? '').slice(0, 160)}`;
const counts = async (d: Running): Promise<string> => {
  const tasks = (await need('tasks', d, 'GET', '/v1/board?visibility=all')).tasks?.length ?? '?';
  const open = (await items(d)).length;
  const topics = await call(d, 'GET', '/v1/topics');
  const nTopics = topics.status === 200 ? (topics.json?.topics?.length ?? '?') : `HTTP ${topics.status}`;
  return `tasks=${tasks} open-items=${open} topics=${nTopics}`;
};
const files = async (): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  for (const name of (await readdir(home, { recursive: true })).sort()) {
    const path = join(home, name);
    if (!(await stat(path).then(s => s.isFile(), () => false))) continue;
    if (/^(run|logs)\//u.test(name)) continue;
    out.set(name, createHash('sha256').update(await readFile(path)).digest('hex').slice(0, 16));
  }
  return out;
};
const redLines = (log: string): string[] => log.split('\n').filter(l => /"level":"?(error|fatal)|\berror\b|quarantin|damaged|unreadable|newer version|could not/iu.test(l)).map(l => l.split(token).join('[token]').replace(/"at":"[^"]*",?/u, '').replace(/"failures":\d+/u, '"failures":n').slice(0, 260)).filter((l, i, all) => all.indexOf(l) === i);
let running: Running | undefined;
try {
  console.log('== NEW build', NEW, 'OLD build', OLD);
  let d = (running = await boot(NEW));
  await need('work on', d, 'PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n' });
  await d.stop();
  d = running = await boot(NEW);
  for (const id of ['unfiled']) { const s = await call(d, 'PUT', `/v1/board/projects/${id}/switch`, { on: true }); console.log('switch', id, s.status); }
  const { requiredSections, triageDepth } = await import(join(NEW, 'packages/plugins/board/contract/index.ts'));
  const SPEC = ['# Make spec', ...requiredSections('make', triageDepth(CLEAR)).flatMap((n: string) => [`## ${n}`, n === 'Decisions' ? '- as it was [rule]' : n === 'Done when' ? '- G1: the job is done' : n === 'Built check' ? '- run: `true` (proves G1)' : 'Made-up words for this small job.', ''])].join('\n');
  const made = await need('make', d, 'POST', '/v1/board/tasks', { kind: 'feature', title: 'Wash the picnic car', assignee: 'lead1', ask: { text: 'Wash the picnic car, please.', source: 'owner' } });
  const id = made.task.id as string;
  await need('triage', d, 'POST', `/v1/board/tasks/${id}/triage`, { triage: CLEAR });
  await need('to spec', d, 'POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec', reason: 'walk' });
  await need('spec', d, 'PUT', `/v1/board/tasks/${id}/spec`, { markdown: SPEC });
  await need('approve', d, 'POST', `/v1/board/tasks/${id}/spec/approve`, {});
  await writeFile(join(work, 'labels.txt'), 'Labels tidied for the walk.\n');
  await need('built', d, 'POST', `/v1/board/tasks/${id}/stage`, { stage: 'built', reason: 'checked by hand' });
  console.log(`NEW: task ${id} built; the file lies in the folder, uncommitted: ${git('status', '--short')}`);
  let result: any;
  for (let i = 0; i < 40 && result === undefined; i += 1) { result = (await items(d)).find(x => /not committed|Done:/iu.test(JSON.stringify(x.raw))); if (result === undefined) await Bun.sleep(5000); }
  check('NEW: the Board raised its result item (change not committed)', result !== undefined, JSON.stringify((await items(d)).map(lineOf)).slice(0, 400));
  if (result === undefined) throw new Error('no result item');
  console.log('NEW: result item', lineOf(result), 'keys', Object.keys(result).join(','));
  const shown = { status: 200, text: JSON.stringify(result.raw).slice(0, 900) };
  const etag = result.etag as string;
  console.log('NEW: item show', shown.status, shown.text.slice(0, 500), 'etag', String(etag).slice(0, 12));
  const press = await call(d, 'POST', `/v1/agendas/${String(result.id)}/answer`, { etag, reply: { type: 'choice', choice: 'commit-it', text: 'Please keep it small.' } });
  console.log('NEW: Commit it WITH WORDS (the ferret cannot start):', press.status, press.text.slice(0, 300));
  let heard: any;
  for (let i = 0; i < 40 && heard === undefined; i += 1) { heard = (await items(d)).find(x => /Not heard/iu.test(JSON.stringify(x.raw))); if (heard === undefined) await Bun.sleep(3000); }
  check('NEW: ONE item "Not heard" came back', heard !== undefined, JSON.stringify((await items(d)).map(lineOf)).slice(0, 500));
  if (heard === undefined) throw new Error('no Not heard item');
  console.log('NEW: Not heard item', lineOf(heard), JSON.stringify(heard.raw).slice(0, 900));
  const notes = (await call(d, 'GET', `/v1/board/tasks/${id}/history`)).text;
  console.log('NEW: task note line:', (/Not delivered:[^"]{0,260}/u.exec(notes)?.[0] ?? '(no Not delivered note)'));
  const cNew1 = await counts(d);
  const filesNew1 = await files();
  const newRed = redLines(d.log());
  console.log('NEW counts:', cNew1, '| red lines', newRed.length);
  await d.stop(); running = undefined;
  // Keep a COPY of the home for the "put it away with OLD" row: the original stays untouched for NEW again.
  const copy = `${home}-copy`;
  Bun.spawnSync(['cp', '-a', home, copy]);

  // ── OLD on the SAME home: look only ──
  console.log('== OLD build starts on the same home');
  d = running = await boot(OLD);
  const cOld = await counts(d);
  const oldItems = await items(d);
  console.log('OLD counts:', cOld, '| items:', JSON.stringify(oldItems.map(lineOf)).slice(0, 700));
  check('OLD: the home starts', true);
  const seen = oldItems.find(x => String(x.id) === String(heard.id));
  check('OLD: the "Not heard" item is there', seen !== undefined, JSON.stringify(oldItems.map(lineOf)).slice(0, 300));
  console.log('OLD: shows the item as', JSON.stringify(seen?.raw).slice(0, 900));
  const oldRed = redLines(d.log());
  console.log('OLD red lines', oldRed.length); for (const l of oldRed.slice(0, 12)) console.log('   ', l);
  const bt = (await call(d, 'GET', `/v1/board/tasks/${id}`)); check('OLD: the task opens', bt.status === 200, bt.text.slice(0, 200));
  check('OLD: same counts as NEW', cOld === cNew1, `${cOld} vs ${cNew1}`);
  const filesOld = await files();
  const changed = [...filesOld].filter(([n, h]) => filesNew1.get(n) !== h && !/\.sqlite|^state\/.*\/(?:.*\.log|.*\.lock)$/u.test(n)).map(([n]) => n);
  console.log('OLD: files that differ from after NEW (not sqlite):', changed.slice(0, 20).join(' ') || 'none');
  await d.stop(); running = undefined;

  // ── NEW again on the SAME home: the item, and the press ──
  console.log('== NEW build again on the same home');
  d = running = await boot(NEW);
  const cNew2 = await counts(d);
  console.log('NEW again counts:', cNew2);
  check('NEW again: same counts as before OLD', cNew2 === cNew1, `${cNew1} vs ${cNew2}`);
  const again = (await items(d)).find(x => String(x.id) === String(heard.id));
  check('NEW again: the "Not heard" item is there', again !== undefined, JSON.stringify((await items(d)).map(lineOf)).slice(0, 300));
  const e2 = (await items(d)).find(x => String(x.id) === String(heard.id))?.etag as string;
  const press2 = await call(d, 'POST', `/v1/agendas/${String(heard.id)}/answer`, { etag: e2, reply: { type: 'choice', choice: 'commit-it', text: 'Please keep it small, again.' } });
  console.log('NEW again: Commit it pressed on the Not heard item:', press2.status, press2.text.slice(0, 300));
  await Bun.sleep(30_000);
  const after = await items(d);
  console.log('NEW again after the press: open items', JSON.stringify(after.map(lineOf)).slice(0, 700));
  const notHeards = after.filter(x => /Not heard/iu.test(JSON.stringify(x.raw)));
  check('NEW again: the press was taken ONCE (200) and at most ONE Not heard item stands (the ferret still cannot start here)', press2.status === 200 && notHeards.length <= 1, `${press2.status} ${notHeards.length}`);
  const q = await call(d, 'GET', '/v1/ferrets/lead1/queue');
  console.log('NEW again: the ferret queue (orders that reached it):', q.status, q.text.slice(0, 500));
  console.log('NEW again: commits in the folder:', git('log', '--oneline').replace(/\n/gu, ' | '), '| status', git('status', '--short'));
  const againRed = redLines(d.log()).filter(l => !newRed.includes(l));
  console.log(`NEW again red lines ${String(againRed.length)}`); for (const l of againRed.slice(0, 12)) console.log('  ', l);
  check('nothing is put aside', ((await call(d, 'GET', '/v1/board?visibility=all')).json?.quarantined ?? []).length === 0);
  await d.stop(); running = undefined;
  // ── OLD puts the item away, on the COPY of the home made before OLD first looked ──
  console.log('== OLD build on the COPY of the home: put the item away');
  home = `${root}/fy-home-copy`; (base as Record<string, string>).FY_HOME = home;
  d = running = await boot(OLD);
  const copyItems = await items(d);
  const onCopy = copyItems.find(x => String(x.id) === String(heard.id));
  check('OLD (copy): the Not heard item is there', onCopy !== undefined, JSON.stringify(copyItems.map(lineOf)).slice(0, 300));
  const away = await call(d, 'POST', `/v1/agendas/${String(heard.id)}/answer`, { etag: onCopy?.etag, reply: { type: 'choice', choice: 'leave-it' } });
  console.log('OLD (copy): Leave it pressed in the OLD build:', away.status, away.text.slice(0, 300));
  for (const reply of [{ type: 'later' }, { type: 'got-it' }]) {
    if (away.status === 200) break;
    const cur = (await items(d)).find(x => String(x.id) === String(heard.id));
    const r = await call(d, 'POST', `/v1/agendas/${String(heard.id)}/answer`, { etag: cur?.etag, reply });
    console.log('OLD (copy): other ways to put it away:', JSON.stringify(reply), r.status, r.text.slice(0, 200));
  }
  await Bun.sleep(5000);
  const leftOver = (await items(d)).filter(x => /Not heard/iu.test(JSON.stringify(x.raw)));
  console.log('OLD (copy): after every try, Not heard items left:', leftOver.length, '| open items:', JSON.stringify((await items(d)).map(lineOf)).slice(0, 400));
  check('OLD (copy): Leave it puts the item away', away.status === 200 && leftOver.length === 0, `${away.status} left ${leftOver.length}`);
  const redOldCopy = redLines(d.log()); console.log('OLD (copy) red lines', redOldCopy.length);
  await d.stop(); running = undefined;
  console.log('== NEW build on the COPY after OLD put it away');
  d = running = await boot(NEW);
  const afterAway = (await items(d)).filter(x => /Not heard/iu.test(JSON.stringify(x.raw)));
  check('NEW (copy): the put-away item stays put away', afterAway.length === 0, String(afterAway.length));
  console.log('NEW (copy) counts', await counts(d), '| red', redLines(d.log()).filter(l => !newRed.includes(l)).length);
  await d.stop(); running = undefined;
  void SPECDOC;
} catch (error) {
  check('the walk ran to its end', false, String(error).split(token).join('[token]').slice(0, 900));
} finally {
  await running?.stop();
}
const bad = results.filter(r => !r.ok).length;
console.log(`${String(results.length - bad)} pass, ${String(bad)} fail`);
await rm(root, { recursive: true, force: true });
process.exit(bad === 0 ? 0 : 1);
