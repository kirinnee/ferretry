import { execSync } from "node:child_process"; import { spawn } from "node:child_process";
// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from "./lib.ts";
const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const FYV = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const step = (label: string, args: string[], max = 600, input?: string): string => { const r = FYV(args, input); out(`  ${label}: rc=${r.code} ${r.text.slice(0, max)}`); return r.text; };
const JEVLOG = join(U, 'jev-calls.jsonl'); const JEVMODE = join(U, 'jev.mode'); writeFileSync(JEVMODE, 'stuck'); writeFileSync(JEVLOG, '');
const calls = (): { mode: string; questionIds: string[]; auth: string; t: string }[] => readFileSync(JEVLOG, 'utf8').split('\n').filter(l => l !== '').map(l => JSON.parse(l));
const wstat = async (): Promise<{ layers: unknown; caps: unknown; decisionApi?: unknown; jevNamed?: unknown; raw: string }> => { const r = await call('GET', '/v1/warden/status'); const j = (r.json ?? {}) as { config?: { layers?: unknown; caps?: unknown } }; return { layers: j.config?.layers, caps: j.config?.caps, raw: JSON.stringify(r.json ?? {}).slice(0, 2000) }; };
const WY = `jev:\n  key: \${secret:JEV_API_KEY}\ndecisionApi:\n  enabled: true\nlayers:\n  jev: true\n  llm: true\ncaps:\n  jevUsdPerDay: 0.5\n  investigationUsdPerDay: 2\n`;
const etagOf = (txt: string): string => (txt.match(/etag:\s*([0-9a-f]{64})/) ?? [])[1] ?? '';
prepWorld();
// certificate for the made-up Jev (self-signed; the daemon is told to trust exactly this one)
const CERT = join(U, 'jev-cert.pem'), KEY = join(U, 'jev-key.pem');
out('  openssl: ' + run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', KEY, '-out', CERT, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1']).code);
process.env.UT_EXTRA_CA = CERT;
let up = await startDaemon('j1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n');
await stopDaemon('SIGTERM'); await sleep(1500); up = await startDaemon('j1b', TREE);
out(`restarted ready=${up.ready}; relay: ` + readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /relay/i.test(l)).slice(-1).join('').slice(0, 200));
// the made-up Jev (https, localhost)
const JEVPORT = Number(process.env.UT_PORT) + 400;
const jev = spawn(process.execPath, [join(import.meta.dir, 'jev-standin.ts')], { env: { ...process.env, JEV_PORT: String(JEVPORT), JEV_LOG: JEVLOG, JEV_MODE_FILE: JEVMODE, JEV_TLS_CERT: CERT, JEV_TLS_KEY: KEY }, stdio: 'ignore', detached: true }); jev.unref();
await sleep(2500);
out('  made-up Jev answers: ' + (await fetch(`https://localhost:${JEVPORT}/v1/systemone`, { method: 'POST', body: '{"questions":{"waiting_on_real":{}}}', tls: { ca: readFileSync(CERT, 'utf8') } } as RequestInit).then(r => r.text()).catch(e => 'ERR ' + String(e))).slice(0, 200));
writeFileSync(JEVLOG, '');
step('secret set', ['secret', 'set', 'JEV_API_KEY'], 200, 'sk-example-not-a-key\n');
// a quiet ferret exists BEFORE the file is written (a flag needs one)
const R = 'cc-host'; step('runtime link', ['runtime', 'link', 'claude-code', '--yes', '--name', R], 200); await sleep(3000);
const D = join(U, 'wd'); mkdirSync(D, { recursive: true }); run(['git', 'init', '-q', '.'], { cwd: D });
const before = await wstat(); out(`=== ROW 1: BEFORE the file: layers ${JSON.stringify(before.layers)} caps ${JSON.stringify(before.caps)}; Jev calls so far ${calls().length}`);
// ---- ROW 2: the hand-written file is HELD
writeFileSync(join(HOME, 'config', 'warden.yaml'), WY); await sleep(5000);
const held = FYV(['config', 'confirm']).text; out('=== ROW 2: the file is written by hand. What waits: ' + held.slice(0, 900));
const afterWrite = await wstat(); out(`  IN EFFECT NOW (before any yes): layers ${JSON.stringify(afterWrite.layers)} caps ${JSON.stringify(afterWrite.caps)}; Jev calls ${calls().length}`);
out(`  config status: ${FYV(['config', 'status']).text.slice(0, 200)}`);
const etag = etagOf(held); out('  etag: ' + etag.slice(0, 12) + '…');
// ---- ROW 3 (terminal yes)
const conf = FYV(['config', 'confirm', 'warden.yaml', '--etag', etag]); out(`=== ROW 3: terminal yes: \`fy config confirm warden.yaml --etag <etag>\` -> rc=${conf.code} ${conf.text.slice(0, 500)}`);
await sleep(4000);
const afterYes = await wstat(); out(`  IN EFFECT AFTER the yes (no restart): layers ${JSON.stringify(afterYes.layers)} caps ${JSON.stringify(afterYes.caps)}; waiting: ${FYV(['config', 'status']).text.slice(-120)}`);
// ---- the address: point decisions at the made-up Jev (a second held change, named by host)
const WY2 = WY.replace('  enabled: true\n', `  enabled: true\n  endpoint: https://localhost:${JEVPORT}/v1/systemone\n  timeoutMs: 3000\n`) + 'intervalMinutes: 1\nunattendedMinutes: 1\n';
writeFileSync(join(HOME, 'config', 'warden.yaml'), WY2); await sleep(5000);
const held2 = FYV(['config', 'confirm']).text; out('=== ADDRESS CHANGE: what waits now: ' + held2.slice(0, 900));
const e2 = etagOf(held2); if (e2 !== '') { const c2 = FYV(['config', 'confirm', 'warden.yaml', '--etag', e2]); out(`  yes -> rc=${c2.code} ${c2.text.slice(0, 300)}`); } await sleep(4000);
out('  config status: ' + FYV(['config', 'status']).text.slice(0, 300));
// ---- a quiet ferret
const sess = (txt: string): string => (txt.match(/\bmy[0-9a-z]{6}-[0-9a-f]{8}\b/) ?? [''])[0];
const s = step('start quiet ferret', ['start', 'wait', '--agent', R, '--name', 'Quiet one', '--detach'], 300); const fid = sess(s); out('  quiet ferret: ' + fid);
for (const mode of ['stuck', 'working', 'unsure', 'error500']) {
  writeFileSync(JEVMODE, mode); const c0 = calls().length; const t0 = Date.now();
  for (let i = 0; i < 20 && calls().length === c0; i++) await sleep(5000);
  const nc = calls().slice(c0); out(`=== QUIET FERRET, made-up Jev mode "${mode}": waited ${Math.round((Date.now() - t0) / 1000)} s; Jev was asked ${nc.length} time(s): ${nc.map(c => c.questionIds.join('+') + ' auth=' + c.auth).join(' | ')}`);
  await sleep(8000);
  out('  warden status read (ferret flags/answer): ' + (await wstat()).raw.slice(0, 1200));
  out('  ferret now: ' + FYV(['status', fid]).text.slice(0, 420)); out('  ps: ' + FYV(['ps']).text.slice(0, 300)); out('  warden log lines: ' + readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /"scope":"warden"/.test(l) && !/slow to read/.test(l)).slice(-4).map(l => (l.match(/"message":"([^"]{0,160})/) ?? [])[1]).join(' // '));
  out('  agenda/lead heard: ' + FYV(['agenda', 'ls', '--session', fid]).text.slice(0, 200));
}
out(`=== DAILY MONEY / HOURLY CAP: total Jev calls ${calls().length}`);
try { process.kill(-jev.pid!, 'SIGTERM'); } catch { /* gone */ }
out('W80B DONE');
