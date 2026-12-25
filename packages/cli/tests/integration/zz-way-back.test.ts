import { Database } from 'bun:sqlite';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(240_000);

test('a run a newer program wrote, beside one of this program, on a real daemon', async () => {
  const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: true });
  try {
    const found = [...new Bun.Glob('**/loops.sqlite').scanSync({ cwd: daemon.home, dot: true })][0];
    if (found === undefined) throw new Error('no loops.sqlite');
    const db = new Database(join(daemon.home, found));
    db.run('PRAGMA busy_timeout = 10000');
    const config = { folder: daemon.home, runtimes: { builder: 'one', reviewers: ['two'] } };
    const add = (task: string, value: object) =>
      db.run("INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at) VALUES (?, 'unfiled', 'fx-lead', 'active', NULL, ?, 1, NULL)", [task, JSON.stringify(value)]);
    add('F901', { ...config, loop: 'rebuild' });
    add('F902', config);
    const row = (task: string) => db.query('SELECT state, reason, config FROM round_runs WHERE task = ?').get(task) as { state: string; reason: string | null; config: string };
    const from = Date.now();
    while (Date.now() - from < 50_000 && row('F902').state === 'active') await Bun.sleep(500);
    const took = Math.round((Date.now() - from) / 1000);
    await Bun.sleep(20_000);
    console.log(`SEEN F902 (this program's, its task is gone): ${row('F902').state} "${String(row('F902').reason)}" after ${String(took)} s`);
    console.log(`SEEN F901 (a newer program's): ${row('F901').state}, config still ${row('F901').config.includes('rebuild') ? 'its own' : 'CHANGED'}`);
    const status = await daemon.fy('owner', ['round', 'status', 'F901']);
    console.log(`SEEN fy round status F901: exit ${String(status.code)}: ${(status.out + status.err).trim().slice(0, 300)}`);
    const logs = Bun.spawnSync(['grep', '-rhoE', 'a run was written by a newer program[^"]*|a job failed[^"]*|loops-rounds[^,]{0,80}', daemon.home, '--include=*.log', '--include=*.jsonl', '--include=*.ndjson']).stdout.toString();
    console.log(`SEEN log lines: ${JSON.stringify([...new Set(logs.trim().split('\n'))].slice(0, 8))} (${String(logs.split('newer program').length - 1)} x newer program)`);
    expect(row('F901').state).toBe('active');
    expect(row('F902').state).toBe('stopped');
  } finally {
    await daemon.dispose();
  }
});
