/** Computer-restart proof (a throwaway rig, not part of the PR): a REAL daemon with its ferrets in its own tmux, a loop running; the rig's own tmux server and the daemon end, the daemon starts again. Prints what it SEES. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { moneyDaemon, TALK_FERRET } from './daemon.ts';

const T0 = Date.now();
const log = (line: string) => console.log(`+${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s ${line}`);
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
const spec = `# Restart proof\n\n## Goal\n\nKeep the invented file.\n\n## Approach\n\nRun the offline fake model.\n\n## Decisions\n\nKeep all uncommitted work.\n\n## Not doing\n\nNo provider.\n\n## Done when\n\n- G1: The invented file exists.\n\n## Risk\n\nNone.\n\n## Built check\n\n- run: true (proves G1)\n`;

const w = await moneyDaemon();
let verdict = 'NOT RUN';
await w.withPath(async () => {
  const ok = async (method: string, path: string, body?: unknown) => {
    const a = await w.call(method, path, body);
    if (a.status < 200 || a.status >= 300) log(`  !! ${method} ${path}: ${a.status} ${a.text.slice(0, 300)}`);
    return { status: a.status, json: a.status < 300 ? a.json() : ({} as any), text: a.text };
  };
  const stateOf = async (id: string): Promise<string> => {
    const r = await w.call('GET', `/v1/ferrets/${id}`);
    const f = r.status === 200 ? (r.json().ferret ?? r.json()) : undefined;
    return `${f?.state ?? r.status}${f?.cause?.kind ? `(${f.cause.kind})` : ''}`;
  };
  const roles = async () =>
    await w.sql<{ ferret: string; role: string; round: number }>(`SELECT ferret,role,round FROM round_roles ORDER BY started_at`);
  const rounds = async () => {
    const r = await w.sql<any>('SELECT task,generation,state,reason FROM round_runs');
    const n = await w.sql<any>('SELECT task,n,state,missed FROM rounds ORDER BY n');
    return `runs=${JSON.stringify(r)} rounds=${JSON.stringify(n)}`;
  };
  const show = async (label: string) => {
    const rs = await roles();
    const parts: string[] = [];
    for (const r of rs) parts.push(`${r.role}/r${r.round}:${r.ferret}=${await stateOf(r.ferret)}`);
    log(`${label}: ${parts.join(' ')} | ${await rounds()}`);
    return rs;
  };

  await w.confirmLogin();
  const made = await ok('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Restart Proof',
    ask: { text: 'Prove the restart.', source: 'https://example.test/restart-proof' },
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
  await until(async () => ((await stateOf(builder)).startsWith('starting') ? undefined : true), 'builder up', 30_000);
  await Bun.sleep(5_000);
  await show('1. before the restart');

  const socket = join(w.daemon.home, 'state/terminals/tmux.sock');
  log(`2. COMPUTER RESTART: end the rig's own tmux server (${existsSync(socket) ? 'socket present' : 'NO socket'}) and the daemon, then start the daemon again`);
  // A computer restart is a hard stop: the records stay as they were while the machine ran. A clean daemon stop writes every session as stopped,
  // so the rig puts the two files of each ferret back as they were just before the stop.
  const snap = new Map<string, string>();
  for await (const path of new Bun.Glob("ferrets/*/{state,ferret}.json").scan({ cwd: join(w.daemon.home, "state"), onlyFiles: true })) snap.set(path, await Bun.file(join(w.daemon.home, "state", path)).text());
  log(`   snapshot of ${snap.size} ferret files taken (a hard stop leaves them as they were)`);
  await w.restart(async () => {
    for (const [path, text] of snap) await Bun.write(join(w.daemon.home, "state", path), text);
    const tmux = Bun.which('tmux');
    if (tmux !== null && existsSync(socket)) spawnSync(tmux, ['-S', socket, 'kill-server'], { stdio: 'ignore' });
    log('   the daemon is down and the tmux server is gone');
  });
  log('   daemon up again');
  let maxBuilders = 0;
  const dump = async (label: string) => {
    for await (const path of new Bun.Glob("**/*").scan({ cwd: join(w.daemon.home, "state"), onlyFiles: true })) {
      if (/resume|session\.json|state\.json|ferret\.json|\.jsonl$|history|ledger/i.test(path) && !/node_modules/.test(path)) {
        const text = await Bun.file(join(w.daemon.home, "state", path)).text().catch(() => "");
        if (/resume|status|exited|terminal/i.test(path + text.slice(0, 4000))) log(`   ${label} ${path}: ${text.replace(/\s+/g, " ").slice(path.endsWith(".jsonl") ? -1800 : 0, path.endsWith(".jsonl") ? undefined : 700)}`);
      }
    }
  };
  await Bun.sleep(20_000);
  await dump("DIAG");
  const LOOKS = Number(process.env.LOOKS ?? 50);
  for (let i = 1; i <= LOOKS; i += 1) {
    await Bun.sleep(15_000);
    if (i === Number(process.env.RESUME_AT ?? 0)) {
      const back = await ok("POST", `/v1/ferrets/${builder}/resume`, {});
      log(`   Ferretry brings the old builder back (the ordinary resume): HTTP ${back.status}`);
    }
    const rs = await show(`3. +${i * 15}s after the restart`);
    maxBuilders = Math.max(maxBuilders, rs.filter(r => r.role === 'builder' && r.round === 1).length, rs.filter(r => r.role === 'builder').length);
  }
  const final = await roles();
  const builders = final.filter(r => r.role === 'builder' || r.role === 'fixer');
  const live: string[] = [];
  for (const b of builders) if (!(await stateOf(b.ferret)).startsWith('stopped')) live.push(b.ferret);
  verdict = `builders recorded=${builders.length} living=${live.length} (${live.join(',')})`;
  try {
    const text = (await Bun.file(join(w.daemon.home, "logs/fyd.log")).text()).split("\n").filter(line => /resum|auto-resume|terminal_gone|did not come back|stopp/i.test(line));
    for (const line of text.slice(-25)) log(`   fyd.log: ${line.slice(0, 260)}`);
  } catch (error) {
    log(`   no fyd.log: ${String(error)}`);
  }
  log(`RESULT ${verdict} ${builders.length === 1 && live.length === 1 ? 'ONE BUILDER' : 'MORE THAN ONE BUILDER OR NONE'}`);
});
await Promise.race([w.stop(), Bun.sleep(60_000)]);
console.log(`VERDICT ${verdict}`);
process.exit(0);
