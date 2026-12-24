// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const LOG = join(U, 'company.log');
const lines = (): string[] => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(l => l !== '') : []);
const count = (): { claude: number; codex: number; other: number; auth: string } => {
  const l = lines();
  const claude = l.filter(x => x.includes(' GET /api/oauth/usage ')).length;
  const codex = l.filter(x => x.includes(' GET /backend-api/wham/usage ')).length;
  return { claude, codex, other: l.length - claude - codex, auth: `${l.filter(x => x.includes('authorization=yes')).length}/${l.length} with an Authorization header` };
};
let last = count();
const delta = (label: string): string => { const c = count(); const d = `${label}: server saw claude-usage +${c.claude - last.claude}, codex-usage +${c.codex - last.codex}, other +${c.other - last.other} (total ${c.claude}/${c.codex}/${c.other}; ${c.auth})`; last = c; return d; };
const setNum = (five: number, seven: number, cx: number, resetMin = 180): void => { writeFileSync(join(U, 'company.num'), `${five}:${seven}:${cx}`); writeFileSync(join(U, 'company.reset'), String(resetMin)); };
const mode = (m: string): void => writeFileSync(join(U, 'company.mode'), m);
const fyOut = (args: string[]): string => { const r = fy(TREE, args); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 700)}`; };
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12);
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const claudeFile = join(USER_HOME, '.claude', '.credentials.json');
const codexFile = join(USER_HOME, '.codex', 'auth.json');
const writeClaude = (expiresAt: number): void => { mkdirSync(join(USER_HOME, '.claude'), { recursive: true, mode: 0o700 }); writeFileSync(claudeFile, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt } }), { mode: 0o600 }); chmodSync(claudeFile, 0o600); };
const writeCodex = (): void => { mkdirSync(join(USER_HOME, '.codex'), { recursive: true, mode: 0o700 }); writeFileSync(codexFile, JSON.stringify({ tokens: { access_token: `x.${b64({ exp: Math.floor(Date.now() / 1000) + 8 * 3600 })}.x`, refresh_token: 'made-up', account_id: 'made-up' } }), { mode: 0o600 }); chmodSync(codexFile, 0o600); };
const loginDir = join(HOME, 'config', 'logins');
const writeLogin = (id: string, harness: string): void => { mkdirSync(loginDir, { recursive: true }); writeFileSync(join(loginDir, `${id}.yaml`), `harness: ${harness}\nstore: host\n`); };
const logins = async (): Promise<string> => { const r = await call('GET', '/v1/logins'); const arr = (r.json?.logins ?? r.json ?? []) as any[]; return Array.isArray(arr) ? arr.map(l => `${l.id}: ${JSON.stringify(l.status ?? {}).slice(0, 200)} usage=${JSON.stringify(l.usage ?? l.quota ?? l.checkNow ?? '').slice(0, 200)}`).join('\n    ') : r.text.slice(0, 500); };

import { spawn } from 'node:child_process';
const { chromium } = await import('playwright-core');
prepWorld();
const KEY = 'made-up-key-one-aaaa1111';
const logF = (id: string): string => join(HOME, 'config', 'logins', `${id}.yaml`);
const up = await startDaemon('p1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out(`fy verbs for runtime: ${fyOut(['runtime', '--help']).slice(0, 500)}`);
out(`secret: ${fy(TREE, ['secret', 'set', 'WP_KEY'], KEY).code}`);
const mkL = (id: string): string => fyOut(['login', 'add', 'claude-code', '--id', id, '--preset', 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:WP_KEY}', '--env', 'ANTHROPIC_BASE_URL=http://127.0.0.1:9']);
out(`login x: ${mkL('x').slice(0, 120)}`); out(`login y: ${mkL('y').slice(0, 120)}`);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
for (const [n, l] of [['x1', 'x'], ['x2', 'x'], ['y1', 'y']] as const) out(`runtime add ${n}: ${fyOut(['runtime', 'add', n, '--login', l, '--profile', 'ferretry-claude', '--yes', '--add-another']).slice(0, 140)}`);
out(`runtimes: ${fyOut(['runtime', 'ls']).slice(0, 600)}`);
out(`x.yaml: ${readFileSync(logF('x'), 'utf8').replace(/\n/g, ' | ')}`);
// the app and a phone-paired browser
const rootD = U; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts');
writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + TREE + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
const child = spawn('bash', ['-c', `cd /home/kirin/updtest/wt-${TREE} && direnv exec . bun test --timeout 2300000 ${childTest} > ${rootD}/site-child.log 2>&1`], { stdio: 'ignore' });
for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
if (!existsSync(portFile)) { out('SITE BUILD FAILED'); process.exit(3); }
const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const mkPhone = async (w: number, h: number) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, isMobile: w < 500, hasTouch: w < 500, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String(mint.json?.pairUrl ?? ''); const code = String(mint.json?.code ?? '');
  const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  await page.goto(origin + '/pair'); await page.evaluate(h2 => { window.location.hash = h2; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).or(page.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (await page.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click();
  return page;
};
const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const mentions = (t: string): string => { const m = t.match(/[^.]{0,80}logins\/x\.yaml[^.]*\.[^.]*\./); return m === null ? '(no sentence naming config/logins/x.yaml)' : clean(m[0]); };
const runtimesUrl = `${origin}/d/${encodeURIComponent(daemonId)}/settings/runtimes`;
const stateOf = async (): Promise<string> => { const r = await call('GET', '/v1/config/file?path=logins/x.yaml').catch(() => undefined); return String(r?.json?.state ?? `HTTP ${r?.status}`); };
const waitState = async (want: string, ms = 30_000): Promise<string> => { const t0 = Date.now(); let s = await stateOf(); while (s !== want && Date.now() - t0 < ms) { await sleep(1000); s = await stateOf(); } return `${s} after ${Math.round((Date.now() - t0) / 1000)} s`; };
const pg390 = await mkPhone(390, 844); const pg1280 = await mkPhone(1280, 900);
await pg390.goto(runtimesUrl); await pg1280.goto(runtimesUrl); await sleep(7000);
out(`runtimes page at 390 (clean): ${clean(await pg390.locator('body').innerText()).slice(0, 300)}`);
const cleanText = readFileSync(logF('x'), 'utf8');
const cli = join(process.env.UT_CBIN as string, 'fy');
let ferretIdY = ''; let n = 0;
for (const how of ['broken', 'held', 'held2'] as const) {
  out(`\n=== ROW ${how === 'broken' ? 1 : 2}: login x is ${how}, login y beside it`);
  for (const rn of [`xa${n + 1}`, `xb${n + 1}`]) out(`  (before the edit) runtime add ${rn} on x: ${fyOut(['runtime', 'add', rn, '--login', 'x', '--profile', 'ferretry-claude', '--yes', '--add-another']).slice(0, 80)}`);
  const bad = how === 'broken' ? `${cleanText}harness: [this is not\n` : `${cleanText}allowAutoMove: true\n`;
  writeFileSync(logF('x'), bad);
  out(`  x.yaml state: ${await waitState(how === 'broken' ? 'invalid' : 'pending')}`);
  n++;
  const y = `y${n}`;
  out(`  Y: runtime add ${y}: ${fyOut(['runtime', 'add', y, '--login', 'y', '--profile', 'ferretry-claude', '--yes', '--add-another']).slice(0, 220)}`);
  out(`  Y: rename ${y} -> ${y}r: ${fyOut(['runtime', 'rename', y, `${y}r`, '--yes']).slice(0, 220)}`);
  out(`  Y: off ${y}r: ${fyOut(['runtime', 'disable', `${y}r`, '--yes']).slice(0, 220)}`);
  out(`  Y: on ${y}r: ${fyOut(['runtime', 'enable', `${y}r`, '--yes']).slice(0, 220)}`);
  const st = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: `${y}r`, name: `P${n}`, prompt: 'hi' });
  out(`  Y: start a ferret on ${y}r: HTTP ${st.status} ${st.text.slice(0, 200)}`); ferretIdY = String(st.json?.id ?? '');
  await sleep(8000);
  if (ferretIdY !== '') { out(`  Y: stop it: ${fyOut(['stop', ferretIdY]).slice(0, 160)}`); await sleep(3000); out(`  Y: resume it: ${fyOut(['resume', ferretIdY]).slice(0, 160)}`); await sleep(5000); }
  out(`  X: rename xa${n}: ${fyOut(['runtime', 'rename', `xa${n}`, `xa${n}r`, '--yes']).slice(0, 260)}`);
  out(`  X: remove xa${n}r (one of X's runtimes): ${fyOut(['runtime', 'rm', `xa${n}r`, '--yes']).slice(0, 260)}`);
  out(`  fy config status: ${fyOut(['config', 'status']).slice(0, 700)}`);
  out(`  fy config check: ${fyOut(['config', 'check']).slice(0, 400)}`);
  await pg390.reload(); await pg1280.reload(); await sleep(7000);
  out(`  page 390: ${mentions(clean(await pg390.locator('body').innerText()))}`);
  out(`  page 1280: ${mentions(clean(await pg1280.locator('body').innerText()))}`);
  await pg390.screenshot({ path: join(U, `wp-${how}-390.png`) });
  // mend: broken -> put the clean file back by hand; held -> the owner's yes
  if (how === 'broken') writeFileSync(logF('x'), cleanText);
  else if (how === 'held') {
    out('  THE YES AT THE PAGE (Settings, 390): ' );
    const sp = await mkPhone(390, 844); await sp.goto(`${origin}/d/${encodeURIComponent(daemonId)}/settings`); await sleep(6000);
    out('    settings text: ' + clean(await sp.locator('body').innerText()).slice(0, 500));
    const files = sp.getByRole('link', { name: /files/i }).or(sp.getByRole('button', { name: /files/i })).first();
    if ((await files.count()) > 0) { await files.click(); await sleep(5000); } else { await sp.goto(`${origin}/d/${encodeURIComponent(daemonId)}/settings/files`); await sleep(5000); }
    out('    Files page: ' + clean(await sp.locator('body').innerText()).slice(0, 700));
    out('    buttons: ' + (await sp.locator('button').allInnerTexts()).map(clean).filter(x => x !== '').join(' | ').slice(0, 400));
    await sp.screenshot({ path: join(U, 'wp-held-files-390.png') });
    const yes = sp.getByRole('button', { name: /^(allow|confirm|yes|apply|allow it|confirm it)/i }).first();
    if ((await yes.count()) > 0) { await yes.click(); await sleep(4000); const dlg = sp.locator('[data-step-up-dialog]'); out('    pressed it; a passkey window: ' + (await dlg.isVisible().catch(() => false)) + '; page now: ' + clean(await sp.locator('body').innerText()).slice(0, 300)); const again = sp.getByRole('button', { name: /^(allow|confirm|yes|apply)/i }); if ((await again.count()) > 0 && !(await dlg.isVisible().catch(() => false))) { out('    a second step button: ' + clean(await again.first().innerText())); await again.first().click(); await sleep(4000); } }
    else out('    NO allow/confirm button found at the page');
    await sp.context().close();
  } else {
    out(`    fy config confirm --help: ${fyOut(['config', 'confirm', '--help']).slice(0, 400)}`);
    const r = Bun.spawnSync(['script', '-qec', `${cli} config confirm logins/x.yaml`, '/dev/null'], { cwd: PROJ, env: envFor() as Record<string, string>, stdin: new TextEncoder().encode('y\n'), stdout: 'pipe', stderr: 'pipe', timeout: 30000 });
    out(`  the owner's yes (fy config confirm at a terminal, answered y): rc=${r.exitCode} ${(r.stdout.toString() + r.stderr.toString()).replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  const t0 = Date.now(); out(`  after the mend: state ${await waitState('ok', 40_000)}`);
  await sleep(10_000);
  out(`  page 390 WITHOUT a reload, ${Math.round((Date.now() - t0) / 1000)} s after the mend: ${mentions(clean(await pg390.locator('body').innerText()))}`);
  out(`  fy config status after: ${fyOut(['config', 'status']).slice(0, 300)}`);
  writeFileSync(logF('x'), cleanText);
  await sleep(3000);
}
// ---- row 3: 4788
out('\n=== ROW 3: a login page left open, the key changed, the ferret restarted');
const x1 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'x1', name: 'P3', prompt: 'hi' }); const fid = String(x1.json?.id ?? ''); out(`  ferret on x1: HTTP ${x1.status} ${fid}`);
await sleep(10_000);
const loginUrl = `${origin}/d/${encodeURIComponent(daemonId)}/settings/logins/logins#machines/${encodeURIComponent(daemonId)}/sign-ins/x`;
const pg = await mkPhone(390, 844); await pg.goto(loginUrl); await sleep(7000);
const oldLine = async (): Promise<string> => { const e = pg.locator('[data-login-old-key]'); return (await e.count()) === 0 ? '(no old-key line)' : clean(await e.innerText()); };
out(`  before the key changes: ${await oldLine()}`);
out(`  the key changes (fy secret set): ${fy(TREE, ['secret', 'set', 'WP_KEY'], 'made-up-key-two-bbbb2222').code}`);
await sleep(5000); out(`  /v1/restarts: ${(await call('GET', '/v1/restarts')).text.slice(0, 300)}`);
await pg.reload(); await sleep(7000); out(`  page after the change: ${await oldLine()}`);
const tR = Date.now(); out(`  Restart CLI (fy restart): ${fyOut(['restart', fid]).slice(0, 160)}`);
let gone = -1; for (let i = 0; i < 40; i++) { await sleep(3000); if ((await oldLine()) === '(no old-key line)') { gone = Math.round((Date.now() - tR) / 1000); break; } }
out(`  the old-key line on the open page (no reload) ${gone < 0 ? 'was STILL THERE after 120 s' : `went after ${gone} s`}; last text: ${await oldLine()}`);
await browser.close(); child.kill('SIGTERM');
out('\nWP DONE');
