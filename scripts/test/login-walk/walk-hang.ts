/** Login-limit walk, "the write of the item hangs" (kaiya): two logins past their hard limit, the Asks write of the FIRST login's item hangs
 *  (a throwaway line of the walk's own commit, see ship.sh `hang`), then it answers; then the raise, the item closes, a second higher limit. All values invented. */
import { readFile } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';

process.env.WALK_TWO = '1';
const hangFile = `/tmp/walk-hang-item-${process.pid}`;
process.env.WALK_HANG_FILE = hangFile;
await Bun.write(hangFile, 'hold');
const { moneyDaemon } = await import('./daemon.ts');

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

const w = await moneyDaemon();
await w.withPath(async () => {
  const ok = async (method: string, path: string, body?: unknown) => {
    const a = await w.call(method, path, body);
    if (a.status < 200 || a.status >= 300) log(`  !! ${method} ${path}: ${a.status} ${a.text.slice(0, 300)}`);
    return { status: a.status, json: a.status < 300 ? a.json() : ({} as any), text: a.text };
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
  const limitItem = (r: { title: string }) => r.title.includes('daily spend limit');
  const itemsOf = (login: string) => asks().filter(r => limitItem(r) && r.title.startsWith(login + ' '));
  const itemsLine = () => ['talk', 'steady'].map(l => `${l}: ${itemsOf(l).map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ') || 'no item'}`).join(' | ');
  const state = async (id: string) => {
    const r = await w.call('GET', `/v1/ferrets/${id}`);
    return r.status === 200 ? String(r.json().ferret?.state ?? r.json().state) : `HTTP ${r.status}`;
  };
  const newFerret = async (runtime: string) => {
    const r = await w.call('POST', '/v1/ferrets', { folder: w.work(), runtime });
    return { status: r.status, id: r.status < 300 ? ((r.json().ferret?.id ?? r.json().id) as string) : undefined, text: r.text.slice(0, 300) };
  };

  await w.confirmLogin();
  { const z = await w.person('POST', '/v1/usage/time-zone', { timeZone: 'America/Los_Angeles' }); log('00. a device reports its time zone America/Los_Angeles: HTTP ' + z.status); }
  const b0 = await ok('GET', '/v1/usage/budgets');
  log('0. budgets in effect: ' + b0.text.slice(0, 380));

  // 1. two ferrets, one on each limited login; the item write of the FIRST login to be told hangs while the hang file exists
  const t = await newFerret('claude-default');
  const s = await newFerret('steady-rt');
  log(`1. a ferret on talk: HTTP ${t.status} ${t.id ?? t.text}; a ferret on steady: HTTP ${s.status} ${s.id ?? s.text}; the item write is switched to HANG (file ${hangFile})`);
  if (t.id === undefined || s.id === undefined) return;
  await Bun.sleep(8000);
  log(`   states: talk=${await state(t.id)} steady=${await state(s.id)}`);

  // 2. both logins past their HARD limit at the same time ($1.20 each)
  await w.appendSpend(t.id, 1_200_000);
  await w.appendSpend(s.id, 1_200_000);
  const spendAt = Date.now();
  log('2. spend $1.20 on talk and $1.20 on steady (hard limit $1.00 each) at the same moment');
  const stoppedAt: Record<string, number> = {};
  const firstItemAt: Record<string, number> = {};
  await until(async () => {
    for (const [name, id] of [['talk', t.id!], ['steady', s.id!]] as const) {
      if (stoppedAt[name] === undefined && (await state(id)) === 'stopped') { stoppedAt[name] = Date.now(); log(`   (stop) ${name}'s ferret stopped ${((Date.now() - spendAt) / 1000).toFixed(1)}s after the spend`); }
      if (firstItemAt[name] === undefined && itemsOf(name).length > 0) { firstItemAt[name] = Date.now(); log(`   (item) the item of ${name} appeared ${((Date.now() - spendAt) / 1000).toFixed(1)}s after the spend (hang file still there: ${await Bun.file(hangFile).exists()})`); }
    }
    return stoppedAt.talk !== undefined && stoppedAt.steady !== undefined ? true : undefined;
  }, 'both ferrets stopped while the item write hangs', 300_000, 2000);
  await Bun.sleep(30_000);
  log(`   30 s later, write still hanging: ${itemsLine()}`);
  log(`   states: talk=${await state(t.id)} steady=${await state(s.id)}`);

  // 3. a ferret started LATER, on each login, while the write still hangs
  const t2 = await newFerret('claude-default');
  const s2 = await newFerret('steady-rt');
  log(`3. a ferret started later while the write hangs: talk HTTP ${t2.status} ${t2.id ?? t2.text}; steady HTTP ${s2.status} ${s2.id ?? s2.text}`);
  const later: [string, string][] = [];
  if (t2.id !== undefined) later.push(['talk-later', t2.id]);
  if (s2.id !== undefined) later.push(['steady-later', s2.id]);
  if (later.length > 0) {
    await w.appendSpend(t.id, 100_000);
    const stopLater: Record<string, number> = {};
    const t3 = Date.now();
    await until(async () => {
      for (const [n, id] of later) if (stopLater[n] === undefined && (await state(id)) === 'stopped') { stopLater[n] = Date.now(); log(`   (stop) ${n} stopped ${((Date.now() - t3) / 1000).toFixed(1)}s after it was started`); }
      return Object.keys(stopLater).length === later.length ? true : undefined;
    }, 'the later ferrets to be stopped', 200_000, 2000);
    log(`   states: ${await Promise.all(later.map(async ([n, id]) => `${n}=${await state(id)}`)).then(x => x.join(' '))}`);
  }

  // 4. the write answers: exactly one item for each login?
  const { unlink } = await import('node:fs/promises');
  await unlink(hangFile).catch(() => {});
  const freeAt = Date.now();
  log('4. the hang is switched OFF: the write answers');
  await until(async () => (itemsOf('talk').length > 0 && itemsOf('steady').length > 0 ? true : undefined), 'an item for each login after the write answers', 240_000, 3000);
  log(`   ${((Date.now() - freeAt) / 1000).toFixed(0)}s after the write answers: ${itemsLine()}`);
  await Bun.sleep(90_000);
  log(`   90 s later (any second item?): ${itemsLine()}`);

  // 5. raise both limits (held for the owner), confirm: the items close?
  const before = await ok('GET', `/v1/config/file?path=${encodeURIComponent('usage.yaml')}`);
  const put = await w.person('PUT', '/v1/config/file', { path: 'usage.yaml', text: 'budgets:\n  talk:\n    daily: { trigger: 2.0, hard: 3.0 }\n  steady:\n    daily: { trigger: 2.0, hard: 3.0 }\n', etag: before.json.etag });
  const status = await ok('GET', '/v1/config/status');
  const pending = (status.json.pending ?? []).find((p: { path: string }) => p.path === 'usage.yaml');
  log(`5. raise both to trigger $2 / hard $3: HTTP ${put.status}, held: ${pending !== undefined}`);
  await Bun.sleep(5000);
  log(`   while HELD, items: ${itemsLine()}`);
  const confirmAt = Date.now();
  if (pending !== undefined) await ok('POST', '/v1/config/confirm', { path: pending.path, etag: pending.etag });
  log('   confirmed at the machine');
  const closed = await until(async () => (['talk', 'steady'].every(l => itemsOf(l).length > 0 && itemsOf(l).every(r => r.state !== 'open')) ? true : undefined), 'both limit items to close', 180_000, 3000);
  log(`   (d) ${closed === true ? 'BOTH items CLOSED' : 'an item is STILL OPEN'} ${((Date.now() - confirmAt) / 1000).toFixed(0)}s after the confirm: ${itemsLine()}`);

  // 6. a second, higher limit the same day: talk only ($3.00), steady stays under it
  const t4 = await newFerret('claude-default');
  log(`6. a new ferret on talk after the raise: HTTP ${t4.status} ${t4.id ?? t4.text}`);
  if (t4.id !== undefined) {
    const idsBefore = new Set(asks().filter(limitItem).map(r => r.id));
    await Bun.sleep(8000);
    await w.appendSpend(t4.id, 2_500_000);
    const hitAt = Date.now();
    log('   spend +$2.50 on talk (about $4.00 today): the NEW hard limit $3.00 passed; steady stays at $1.20');
    const fresh = await until(async () => { const f = asks().filter(r => limitItem(r) && !idsBefore.has(r.id)); return f.length > 0 ? f : undefined; }, 'a NEW limit item for the second hit', 300_000, 3000);
    log(`   (e) ${fresh === undefined ? 'NO new item' : 'a NEW item ' + ((Date.now() - hitAt) / 1000).toFixed(0) + 's after the second hit: ' + fresh.map(r => `ask ${r.id} [${r.state}] ${r.title}`).join(' ; ')}`);
    log(`   (e) the new ferret: ${await state(t4.id)}; all items: ${itemsLine()}`);
  }
  for (const [n, id] of [['talk', t.id], ['steady', s.id]] as const) {
    const c = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '(no causes)');
    for (const l of c.trim().split('\n')) log(`      ${n} causes: ${l.slice(0, 300)}`);
  }
  log(`   all asks: ${asks().map(r => `${r.id}[${r.state}] ${r.title}`).join(' ; ').slice(0, 700)}`);
  const sock = join(w.daemon.home, 'state/terminals/tmux.sock');
  if (import.meta.url.includes('/home/kirin/runs/') && sock.startsWith(w.daemon.home + '/') && (await Bun.file(sock).exists())) {
    const killed = Bun.spawn(['tmux', '-S', sock, 'kill-server'], { stdout: 'pipe', stderr: 'pipe' });
    log('   end of run: tmux kill-server on its own socket -> exit ' + (await killed.exited));
  } else log('   end of run: no tmux kill (not a server run, or the socket is gone)');
});
await w.stop();
process.exit(0);
