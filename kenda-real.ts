// Real daemons, made-up garden. argv: <new root> <old root>
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
const [NEW, OLD] = process.argv.slice(2) as [string, string];
const root = path.join(tmpdir(), `kenda-real-${randomUUID().slice(0, 8)}`);
const home = path.join(root, 'fy-home');
await mkdir(path.join(root, 'user-home'), { recursive: true });
await mkdir(path.join(home, 'config'), { recursive: true });
await Bun.write(path.join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'kenda', createdAt: '2026-12-28T00:00:00.000Z' }));
await Bun.write(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
// One ferret that owns the tasks, with a credential of its own; it has no pane and never ran.
const GARDENER = 'gardener'; const token = `fys_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')}`;
const born = '2026-12-28T00:00:00.000Z';
await Bun.write(path.join(home, 'state/ferrets', GARDENER, 'ferret.json'), JSON.stringify({ format: 1, id: GARDENER, name: GARDENER, role: 'lead', mode: 'auto', harness: 'codex', runner: 'tmux', folder: root, state: 'starting', birth: 'person', createdAt: born, stateAt: born }));
await Bun.write(path.join(home, 'state/ferrets/tokens.json'), JSON.stringify({ format: 1, tokens: [{ ferret: GARDENER, digest: createHash('sha256').update(token).digest('hex'), issuedAt: born }] }), { mode: 0o600 });
let bad = 0;
const check = (name: string, ok: boolean, more: unknown = ''): void => { if (!ok) bad += 1; console.log(`${ok ? 'OK ' : 'BAD'} ${name} ${ok ? '' : JSON.stringify(more).slice(0, 700)}`); };
const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
const port = probe.port; await probe.stop(true);
const url = `http://127.0.0.1:${port}`;
let child: any; let logs = '';
const envOf = () => ({ PATH: process.env.PATH ?? '', HOME: path.join(root, 'user-home'), FY_HOME: home, FY_PORT: String(port), LANG: 'C.UTF-8', FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off', FYD_BACKGROUND_DELAY_SECONDS: '3600', FY_TEST_PARENT_PID: String(process.pid) });
const start = async (where: string) => {
  logs = '';
  child = Bun.spawn([process.execPath, '--preload', path.join(where, 'packages/core/kernel/tests/support/offline-guard.ts'), path.join(where, 'packages/core/kernel/host/fyd.ts')], { cwd: where, env: envOf(), stdout: 'pipe', stderr: 'pipe' });
  const mine = child;
  const pump = async (s: any) => { for await (const c of s) logs += new TextDecoder().decode(c); };
  void pump(mine.stdout); void pump(mine.stderr);
  for (let i = 0; i < 600 && !/\bfyd \S+ ready \(/u.test(logs); i += 1) { if (mine.exitCode !== null) throw new Error(`exited ${logs.slice(-3000)}`); await Bun.sleep(200); }
  if (!/\bfyd \S+ ready \(/u.test(logs)) throw new Error(`not ready ${logs.slice(-3000)}`);
};
const stop = async (hard = false) => { child.kill(hard ? 'SIGKILL' : 'SIGTERM'); await child.exited; };
let admin = '';
const call = async (method: string, route: string, body?: unknown) => {
  const r = await fetch(`${url}${route}`, { method, headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = text; } return { status: r.status, json, headers: r.headers };
};
const fy = async (where: string, ...args: string[]) => {
  const p = Bun.spawn([process.execPath, path.join(where, 'packages/cli/bin/fy.ts'), ...args], { cwd: root, env: { ...envOf(), FY_URL: url }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
};
const asFerret = async (where: string, ...args: string[]) => {
  const p = Bun.spawn([process.execPath, path.join(where, 'packages/cli/bin/fy.ts'), ...args], { cwd: root, env: { ...envOf(), FY_URL: url, FY_SESSION_TOKEN: token, FY_SESSION_ID: GARDENER }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
};
const RECORD = { kind: 'make', size: 'large', clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: false, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false }, assumptions: [], discovery: ['survey'], risk: { level: 'low', tags: [] }, emergency: false };
const make = async (title: string) => {
  const made = await fy(NEW, 'task', 'new', title, '--kind', 'feature', '--ask', 'Do it.', '--ask-source', 'chat', '--assignee', GARDENER, '--json');
  let id = ''; try { const j = JSON.parse(made.out); id = (j.task ?? j.card).id; } catch { throw new Error(`new: ${made.out} ${made.err}`); }
  const t = await call('POST', `/v1/board/tasks/${id}/triage`, { triage: RECORD });
  const s = await call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'discovery' });
  check(`${id} is in Discovery`, t.status === 200 && s.status === 200, [t.json, s.json]);
  return id;
};
const stageOf = async (id: string) => (await call('GET', `/v1/board/tasks/${id}`)).json.task?.work?.stage;
const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
try {
  // A garden of 40 pages in groups, with a picture.
  const garden = path.join(root, 'garden'); await mkdir(path.join(garden, 'pictures'), { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const shown = path.join(root, 'shown'); await mkdir(path.join(shown, 'pictures'), { recursive: true }); await Bun.write(path.join(shown, 'pictures/bed.png'), png); await Bun.write(path.join(shown, 'a.md'), '# A\n\n![bed](pictures/bed.png)\n');
  await Bun.write(path.join(garden, 'overview.md'), '# The garden\n\nHow it shall be. See [page 1](page-1.md).\n');
  const names = Array.from({ length: 39 }, (_, i) => `page-${i + 1}`);
  for (const n of names) await Bun.write(path.join(garden, `${n}.md`), `# ${n}\n\n${'Water comes from the tank. '.repeat(200)}\n`);
  await Bun.write(path.join(garden, 'pages.yaml'), `pages:\n  - overview\n  - group: Water\n    pages: [${names.slice(0, 20).join(', ')}]\n  - group: Earth\n    pages: [${names.slice(20).join(', ')}]\n`);

  await start(NEW); admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
  const put = await call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n' }); if (put.status !== 200) throw new Error(JSON.stringify(put.json));
  await stop(); await start(NEW);
  const list = await fy(NEW, 'plugin', 'list'); console.log(list.out.split('\n').filter(l => /board|agenda|asks|topics|off|fail/iu.test(l)).join('\n'), list.err);
  console.log(logs.split('\n').filter(l => /board|design|warn|error|refus/iu.test(l)).slice(0, 12).join('\n'));
  const plain = await make('Paint the fence');
  const moved = await call('POST', `/v1/board/tasks/${plain}/stage`, { stage: 'spec', discovery: { outcome: { outcome: 'clear' } } });
  check('a large task without a design goes to its spec as today', moved.status === 200 && (await stageOf(plain)) === 'spec', moved.json);
  check('its design is null', (await call('GET', `/v1/board/tasks/${plain}/design`)).json.design === null);

  const id = await make('Water the garden');
  const looked = await fy(NEW, 'task', 'design', '--check', garden); check('--check', looked.code === 0 && looked.out.includes('40 pages'), looked);
  for (const flags of [['--check', shown], [id, '--from', shown], [id, '--from', shown, '--draft']]) { const no = await fy(NEW, 'task', 'design', ...flags); check('PICTURE fy refuses: ' + flags[0], no.code !== 0 && (no.err + no.out).includes('Pictures in a design come with the next version') && (no.err + no.out).includes('a.md:3'), no); if (flags[0] === '--check') console.log(no.err.trim()); }
  { const text = '# A\n\n<IMG src=x.svg>\n'; const s1 = sha(text); await call('PUT', `/v1/board/tasks/${id}/design/parts/${s1}`, { kind: 'page', text }); const no = await call('PUT', `/v1/board/tasks/${id}/design`, { content: { pages: [{ id: 'a', title: 'A', sha: s1, bytes: Buffer.byteLength(text) }], pictures: [] } }); check('PICTURE the route refuses', no.status === 400 && JSON.stringify(no.json).includes('a, line 3'), no.json); console.log(JSON.stringify(no.json)); }
  check('PICTURE nothing is kept', (await call('GET', `/v1/board/tasks/${id}/design`)).json.design === null);
  const t0 = performance.now(); const handed = await fy(NEW, 'task', 'design', id, '--from', garden); const ms = Math.round(performance.now() - t0);
  check(`--from hands 40 pages over (${ms} ms, the start of fy in it)`, handed.code === 0 && handed.out.includes('version 1 handed over'), handed); console.log(handed.out.trim());
  let d = (await call('GET', `/v1/board/tasks/${id}/design`)).json.design;
  check('it waits for the yes', d?.state === 'waits' && d.pages.length === 40 && d.canApprove === true, d); console.log('agenda', d?.agenda, 'approver', d?.approver, JSON.stringify(d?.reasons));
  if (d?.agenda) { const item = await call('GET', `/v1/agenda/items/${d.agenda}`); console.log('item', item.status, JSON.stringify(item.json).slice(0, 400)); }
  const asked = async (task: string) => { const q = await call('GET', '/v1/questions'); return { status: q.status, mine: (q.json.questions ?? []).filter((e: any) => e.read?.agenda?.links?.tasks?.includes(task)) }; };
  const withAgenda = await asked(id); check('CARD Agenda on: the real item says its text is elsewhere', withAgenda.status === 200 && withAgenda.mine.length === 1 && withAgenda.mine[0].textElsewhere === true, withAgenda);
  const off = await call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\nagenda: off\n', ...(put.json?.etag ? { etag: put.json.etag } : {}) }); console.log('agenda off', off.status, JSON.stringify(off.json).slice(0, 300));
  await stop(); await start(NEW);
  const l2 = await fy(NEW, 'plugin', 'list'); console.log(l2.out.split('\n').filter(l => /^agenda/u.test(l)).join('\n'));
  check('CARD the Agenda is off', /^agenda +\S+ +off/mu.test(l2.out), l2.out);
  const without = await asked(id); check('CARD Agenda off: the item from before says it too', without.mine.length === 1 && without.mine[0].textElsewhere === true && without.mine[0].read.action.type === 'choice', without);
  const id9 = await make('Feed the bees'); const h9 = await fy(NEW, 'task', 'design', id9, '--from', garden); check('CARD a design handed over while the Agenda is off', h9.code === 0, h9);
  const fresh = await asked(id9); check('CARD and its question says it', fresh.mine.length === 1 && fresh.mine[0].textElsewhere === true, fresh); console.log('CARD question', JSON.stringify(fresh.mine[0] ?? null).slice(0, 700));
  const on2 = await call('PUT', '/v1/config/file', { path: 'plugins.yaml', text: 'work: on\n', ...(off.json?.etag ? { etag: off.json.etag } : {}) }); check('CARD the Agenda is on again', on2.status === 200, on2.json);
  await stop(); await start(NEW);

  console.log('ferrets', JSON.stringify((await call('GET', '/v1/ferrets')).json).slice(0, 500));
  const waiting = await make('Build the shed'); await fy(NEW, 'task', 'design', waiting, '--from', garden);
  // Killed hard: what was answered is there again.
  await stop(true); await start(NEW);
  d = (await call('GET', `/v1/board/tasks/${id}/design`)).json.design; check('after a hard stop it still waits', d?.state === 'waits' && d.pages.length === 40, d);
  const yes = await call('POST', `/v1/board/tasks/${id}/design/approve`, { version: 1 });
  check('Approve moves the task to its spec', yes.status === 200 && yes.json.design.state === 'approved' && (await stageOf(id)) === 'spec', yes.json);
  const got = path.join(root, 'got'); const get = await fy(NEW, 'task', 'design', id, '--get', got);
  const same = await Promise.all(['overview.md', ...names.map(n => `${n}.md`)].map(async f => sha(new Uint8Array(await readFile(path.join(got, f)))) === sha(new Uint8Array(await readFile(path.join(garden, f))))));
  check('--get writes the same bytes', get.code === 0 && same.every(Boolean), get); console.log(get.out.trim());
  const back = await fy(NEW, 'task', 'design', '--check', got); check('what --get wrote is good to hand over', back.code === 0, back);
  await stop();
  const files = async () => { const dir = path.join(home, 'state/board/designs'); const list = await readdir(dir); let sum = 0; for (const f of list) sum += (await stat(path.join(dir, f))).size; return `${list.length} files ${sum} bytes db ${sha(new Uint8Array(await readFile(path.join(home, 'state/board/designs.sqlite')))).slice(0, 12)}`; };
  const before = await files(); console.log('parts', before);

  console.log('--- the step back to the older 5.0');
  await start(OLD);
  check('the older one is up and reads the board', (await stageOf(id)) === 'spec' && (await stageOf(waiting)) === 'discovery');
  const oldShow = await fy(OLD, 'task', 'show', waiting); check('the older fy shows the task', oldShow.code === 0, oldShow); console.log(oldShow.out.split('\n').slice(0, 14).join('\n'));
  const oldNew = await fy(OLD, 'task', 'new', 'Made on the older one', '--kind', 'feature', '--ask', 'Do it.', '--ask-source', 'chat', '--assignee', GARDENER, '--json'); check('the older one writes tasks', oldNew.code === 0, oldNew);
  const oldMove = await call('POST', `/v1/board/tasks/${waiting}/stage`, { stage: 'spec', discovery: { outcome: { outcome: 'clear' } } }); check('and moves the one whose design waits', oldMove.status === 200, oldMove.json);
  console.log('older log about designs:', logs.split('\n').filter(l => /design|damaged|unknown/iu.test(l)).slice(0, 8).join('\n') || 'nothing');
  await stop();
  check('it left the designs as they were', (await files()) === before, [await files(), before]);

  console.log('--- forward again');
  await start(NEW);
  d = (await call('GET', `/v1/board/tasks/${id}/design`)).json.design; check('the approved one counts', d?.state === 'approved' && d.inForce === 1, d);
  d = (await call('GET', `/v1/board/tasks/${waiting}/design`)).json.design; check('the other one still waits', d?.state === 'waits', d);
  const page = await call('GET', `/v1/board/tasks/${waiting}/design/parts/${d.pages[5].sha}`); check('its pages are read', page.json.kind === 'page' && sha(page.json.text) === d.pages[5].sha, page.json);
  const yes2 = await call('POST', `/v1/board/tasks/${waiting}/design/approve`, { version: 1 }); check('and its yes is taken', yes2.status === 200, yes2.json);
  await stop();

  console.log('--- comments');
  await start(NEW);
  const on = '/v1/board/tasks/' + waiting + '/design/comments';
  const pg = d.pages[5];
  const c1 = await call('POST', on, { page: pg.id, sha: pg.sha, quote: 'Water comes from the tank.', nth: 3, words: 'twice a day in summer' });
  const c2 = await call('POST', on, { page: 'overview', sha: d.pages[0].sha, words: 'say who waters' });
  check('two comments are kept', c1.status === 200 && c2.json.comment?.number === 2, [c1.json, c2.json]);
  await stop(true); await start(NEW);
  let cs = (await call('GET', on)).json.comments; check('after a hard stop they wait unsent', cs?.length === 2 && cs.every((c: any) => c.state === 'draft'), cs);
  const sent = await call('POST', on + '/send', {}); check('sent with one press', sent.json.sent === 2, sent.json); console.log(JSON.stringify(sent.json));
  cs = (await call('GET', on)).json.comments; check('they are open', cs?.every((c: any) => c.state === 'open'), cs);
  const seen = await fy(NEW, 'task', 'comments', waiting); check('fy task comments', seen.code === 0 && seen.out.includes('twice a day in summer'), seen); console.log(seen.out.trim());
  const no = await fy(NEW, 'task', 'comments', waiting, 'done', '--answer', '1'); check('the owner does not answer', no.code !== 0, no); console.log(no.err.trim());
  const ans = await asFerret(NEW, 'task', 'comments', waiting, 'done, twice from May on', '--answer', '1'); check('its ferret answers', ans.code === 0, ans); console.log(ans.out.trim(), ans.err.trim());
  cs = (await call('GET', on)).json.comments; check('answered', cs?.[0].state === 'answered', cs);
  const fine = await call('POST', on + '/1/settle', {}); check('settled', fine.json.comment?.state === 'settled', fine.json);
  const shown = await call('GET', '/v1/board/tasks/' + waiting); check('the task tells of it', JSON.stringify(shown.json).includes('the owner sent 2 comments on the design'), Object.keys(shown.json));
  await stop();

  console.log('--- a designs file that is damaged');
  const db = path.join(home, 'state/board/designs.sqlite'); const good = new Uint8Array(await readFile(db));
  const { Database } = await import('bun:sqlite'); const later = new Database(db); later.exec("UPDATE meta SET value = 'of a later one' WHERE key = 'schema_hash'"); later.close(); const was = sha(new Uint8Array(await readFile(db)));
  await start(NEW);
  const newer = await call('GET', `/v1/board/tasks/${id}/design`); check('a file of a later build is refused, not touched', newer.status === 503 && sha(new Uint8Array(await readFile(db))) === was, newer.json); console.log(JSON.stringify(newer.json));
  check('and the board goes on', (await call('GET', `/v1/board/tasks/${plain}`)).status === 200);
  await stop(); await Bun.write(db, good); await start(NEW);
  check('the good file back: the design is there', (await call('GET', `/v1/board/tasks/${id}/design`)).json.design?.state === 'approved');
  await stop(); await Bun.write(db, 'this is no database');
  await start(NEW);
  const broken = await call('GET', `/v1/board/tasks/${id}/design`); check('says so, never "no design"', broken.status === 503, broken.json); console.log(JSON.stringify(broken.json));
  const held = await call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'work' }); console.log('a move of the task that has one, by the owner', held.status, JSON.stringify(held.json).slice(0, 200));
  const other = await fy(NEW, 'task', 'new', 'Made while it is damaged', '--kind', 'feature', '--ask', 'Do it.', '--ask-source', 'chat', '--assignee', GARDENER, '--json'); check('tasks are made', other.code === 0, other);
  check('the damaged file is left alone', (await readFile(db, 'utf8')) === 'this is no database');
  const board = await call('GET', `/v1/board/tasks/${plain}`); check('the board itself goes on', board.status === 200, board.json);
  await stop();
} catch (error) { bad += 1; console.log('BAD', String(error), logs.slice(-1500)); if (child?.exitCode === null) await stop(); }
console.log(`REAL bad=${bad} root=${root}`);
process.exit(bad === 0 ? 0 : 1);
