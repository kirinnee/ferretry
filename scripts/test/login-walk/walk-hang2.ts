/** Login-limit walk, "the write of the item hangs" (kaiya): two logins past their hard limit, the Asks write of the FIRST login's item hangs
 *  (a throwaway line of the walk's own commit, see ship.sh `hang`), then it answers; then the raise, the item closes, a second higher limit. All values invented. */
import { readFile } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';

process.env.WALK_TWO = '1';
const walkLines: { at: number; line: string }[] = [];
{
  const original = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    if (line.startsWith('[walk]')) walkLines.push({ at: Date.now(), line });
    original(...args);
  };
}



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
  const ROW = process.env.WALK_HANG_ROW ?? 'H4';
  log(`row ${ROW}; budgets in effect: ` + (await ok('GET', '/v1/usage/budgets')).text.slice(0, 300));
  const logLines = async (): Promise<string[]> => {
    const dir = join(w.daemon.home, 'logs');
    const { readdir } = await import('node:fs/promises');
    const names = (await readdir(dir, { recursive: true }).catch(() => [] as string[])).filter(n => !n.endsWith('/')).sort();
    log('   (log files in the home: ' + (names.join(', ') || 'none') + ')');
    const out: string[] = [];
    for (const n of names) out.push(...(await readFile(join(dir, n), 'utf8').catch(() => '')).split('\n').filter(l => /usage budget|budget|wait "/iu.test(l)));
    return out;
  };
  const stopsOf = async (id: string): Promise<number> => {
    const c = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '');
    return c.split('\n').filter(l => l.includes('"stop') || l.includes('budget')).length;
  };

  // two ferrets on talk, one on steady, one CONTROL on calm (no budget)
  const t = await newFerret('claude-default');
  const t2 = await newFerret('claude-default');
  const s = await newFerret('steady-rt');
  const c = await newFerret('calm-rt');
  log(`1. ferrets: talk ${t.id ?? t.text} + ${t2.id ?? t2.text}; steady ${s.id ?? s.text}; control calm ${c.id ?? c.text}`);
  if (t.id === undefined || t2.id === undefined || s.id === undefined || c.id === undefined) return;
  await Bun.sleep(8000);
  log(`   states: talk=${await state(t.id)}/${await state(t2.id)} steady=${await state(s.id)} calm=${await state(c.id)}`);
  const controlBefore = await state(c.id);

  // 2. the hang stands BEFORE the spend that has to be stopped (sky's order for H1b, H2, H3)
  const spendAt0 = Date.now();
  const hangSeen = async (word: string, ms: number): Promise<boolean> => (await until(async () => (walkLines.some(l => l.line.includes(word)) ? true : undefined), 'the daemon line ' + word, ms, 1000)) === true;
  const stoppedAt: Record<string, number> = {};
  const firstItemAt: Record<string, number> = {};
  let spendAt = spendAt0;
  const watch = async (names: [string, string][], needItems: string[], ms: number, what: string): Promise<void> => {
    await until(async () => {
      for (const [name, id] of names) if (stoppedAt[name] === undefined && (await state(id)) === 'stopped') { stoppedAt[name] = Date.now(); log('   (stop) ' + name + "'s ferret stopped " + ((Date.now() - spendAt) / 1000).toFixed(1) + 's after its spend'); }
      for (const name of needItems) if (firstItemAt[name] === undefined && itemsOf(name).length > 0) { firstItemAt[name] = Date.now(); log('   (item) the notice of ' + name + ' appeared ' + ((Date.now() - spendAt) / 1000).toFixed(1) + 's after its spend'); }
      return names.every(([n]) => stoppedAt[n] !== undefined) && needItems.every(n => firstItemAt[n] !== undefined) ? true : undefined;
    }, what, ms, 2000);
  };
  if (ROW === 'H1') {
    await w.appendSpend(s.id, 1_200_000);
    spendAt = Date.now();
    log('2a. ONLY steady spends $1.20 (hard limit $1.00); waiting for the line that its raise never answers');
    const seen = await hangSeen('H1: the FIRST raise', 240_000);
    log('   the raise hang line was ' + (seen ? 'SEEN ' + ((Date.now() - spendAt) / 1000).toFixed(0) + ' s after the spend' : 'NOT SEEN'));
    await watch([['steady', s.id]], [], 120_000, 'steady stopped');
    log('   waiting TWO MINUTES from the hang line before talk spends');
    const hangAt = walkLines.find(l => l.line.includes('H1: the FIRST raise'))?.at ?? Date.now();
    await Bun.sleep(Math.max(0, hangAt + 120_000 - Date.now()));
    await w.appendSpend(t.id, 1_200_000);
    spendAt = Date.now();
    log('2b. now talk spends $1.20 (hard limit $1.00), 2 minutes after the hang line');
    await watch([['talk', t.id], ['talk2', t2.id]], ['talk'], 420_000, 'talk stopped and its notice there');
  } else if (ROW === 'H2') {
    log('2a. the first read of the ferrets amounts is to hang: waiting for that line before anyone spends');
    const seen = await hangSeen('H2: the FIRST read', 200_000);
    log('   the read hang line was ' + (seen ? 'SEEN ' + ((Date.now() - spendAt0) / 1000).toFixed(0) + ' s into the wait' : 'NOT SEEN in 200 s (the check never asked: this row would not be valid)'));
    await w.appendSpend(t.id, 1_200_000);
    await w.appendSpend(s.id, 1_200_000);
    spendAt = Date.now();
    log('2b. spend $1.20 on talk and $1.20 on steady at the same moment, AFTER the hang line');
    await watch([['talk', t.id], ['talk2', t2.id], ['steady', s.id]], ['talk', 'steady'], 600_000, 'all stopped and both notices there');
  } else {
    // H3: the delay is on from boot; H4: nothing put in
    if (ROW === 'H3b') {
      log('2a. the list the meter reads answers after 6 s every time from the boot: waiting for the fyd.log line "answered after its 5 s limit 3 times in a row" before anyone spends');
      const seen = await until(async () => ((await logLines()).some(l => l.includes('3 times in a row')) ? true : undefined), 'the late-3-times line in fyd.log', 420_000, 5000);
      log('   the line in fyd.log was ' + (seen ? 'SEEN ' + ((Date.now() - spendAt0) / 1000).toFixed(0) + ' s into the wait' : 'NOT SEEN in 420 s'));
    }
    if (ROW === 'H3') { const seen = await hangSeen('H3: read', 120_000); log('   first late read line ' + (seen ? 'SEEN' : 'NOT SEEN in 120 s')); }
    await w.appendSpend(t.id, 1_200_000);
    await w.appendSpend(s.id, 1_200_000);
    spendAt = Date.now();
    log('2. spend $1.20 on talk and $1.20 on steady at the same moment (' + ROW + ')');
    await watch([['talk', t.id], ['talk2', t2.id], ['steady', s.id]], ['talk', 'steady'], 420_000, 'all stopped and both notices there');
  }
  log(`   states: talk=${await state(t.id)}/${await state(t2.id)} steady=${await state(s.id)} calm=${await state(c.id)}`);
  log(`   notices now: ${itemsLine()}`);
  // 3. keep watching: a second item must not come (told ONCE), nothing stopped twice
  await Bun.sleep(150_000);
  log(`3. 150 s later: ${itemsLine()}`);
  const counts = Object.fromEntries(['talk', 'steady'].map(l => [l, itemsOf(l).length]));
  log(`   notices per login (must be 1 each): ${JSON.stringify(counts)}`);
  for (const [n, id] of [['talk', t.id], ['talk2', t2.id], ['steady', s.id], ['calm(control)', c.id]] as const) {
    const cs = await readFile(join(w.daemon.home, 'state/ferrets', id, 'causes.jsonl'), 'utf8').catch(() => '(no causes)');
    for (const l of cs.trim().split('\n')) log(`      ${n} causes: ${l.slice(0, 260)}`);
    log(`   ${n}: stop-like causes ${await stopsOf(id)}; state ${await state(id)}`);
  }
  log(`   the control (calm) was ${controlBefore} before and is ${await state(c.id)} now`);
  const lines = await logLines();
  { const all = walkLines.map(l => `${((l.at - T0) / 1000).toFixed(0)}s ${l.line}`); log('   [walk] lines from the daemon (' + all.length + '), first 6 and last 3: ' + [...all.slice(0, 6), ...all.slice(-3)].join(' | ')); }
  log(`4. budget lines in the daemon log (${lines.length}):`);
  for (const l of lines.slice(0, 40)) log('   LOG ' + l.slice(0, 400));
  const sock = join(w.daemon.home, 'state/terminals/tmux.sock');
  if (import.meta.url.includes('/home/kirin/runs/') && sock.startsWith(w.daemon.home + '/') && (await Bun.file(sock).exists())) {
    const killed = Bun.spawn(['tmux', '-S', sock, 'kill-server'], { stdout: 'pipe', stderr: 'pipe' });
    log('   end of run: tmux kill-server on its own socket -> exit ' + (await killed.exited));
  } else log('   end of run: no tmux kill (not a server run, or the socket is gone)');
});
const stopAt = Date.now();
await w.stop();
console.log(`THE DAEMON ENDED CLEANLY in ${((Date.now() - stopAt) / 1000).toFixed(1)} s`);
process.exit(0);
