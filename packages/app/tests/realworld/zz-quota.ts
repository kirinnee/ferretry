import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const run = mkdtempSync('/tmp/niyah-quota-'); const here = import.meta.dir; const ASKED = `${run}/asked.log`; writeFileSync(ASKED, '');
for (const d of ['home/.local/bin', 'h', 't']) mkdirSync(`${run}/${d}`, { recursive: true });
const jwt = (c: object) => [{ alg: 'none' }, c, 'x'].map(p => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.');
const exp = Math.floor(Date.now() / 1000) + 86_400;
const claims = { exp, email: 'made-up@example.test', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: 'acc-made-up' } };
writeFileSync(`${run}/auth.json`, JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt(claims), access_token: jwt(claims), refresh_token: 'made-up-refresh', account_id: 'acc-made-up' }, last_refresh: new Date().toISOString() }));
copyFileSync(`${here}/zz-fake-claude.sh`, `${run}/home/.local/bin/claude`); chmodSync(`${run}/home/.local/bin/claude`, 0o755);
writeFileSync(`${run}/home/.local/bin/codex`, `#!/bin/sh
case "$*" in *--version*) echo "codex-cli 0.145.0"; exit 0;; esac
case "$*" in *"login --device-auth"*) printf 'Follow these steps to sign in with ChatGPT using device code authorization:\\n\\n1. Open this link in your browser and sign in to your account\\n   https://auth.openai.com/codex/device\\n\\n2. Enter this one-time code (expires in 15 minutes)\\n   0IER-FFQW6\\n'; sleep 2; mkdir -p "$CODEX_HOME"; cp '${run}/auth.json' "$CODEX_HOME/auth.json"; chmod 600 "$CODEX_HOME/auth.json"; echo 'Successfully logged in'; exit 0;; esac
exit 0
`); chmodSync(`${run}/home/.local/bin/codex`, 0o755);
const env = { PATH: process.env.PATH!, HOME: `${run}/home`, FY_HOME: `${run}/h`, FY_PORT: '0', LANG: 'C.UTF-8', TMUX_TMPDIR: `${run}/t`, SHELL: '/bin/bash', TERM: 'xterm-256color', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off', ASKED };
const log = Bun.file(`${run}/out.log`);
const child = Bun.spawn([process.execPath, '--preload', `${here}/zz-preload.ts`, `${here}/../../../core/kernel/host/fyd.ts`], { cwd: run, env, stdout: log, stderr: log });
const until = async <T,>(what: string, f: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> => { const end = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v as NonNullable<T>; } catch {} if (Date.now() > end) throw new Error(`timeout: ${what}`); await Bun.sleep(100); } };
const HOSTS: Record<string, string> = { claude: 'api.anthropic.com/api/oauth/usage', codex: 'chatgpt.com/backend-api/wham/usage', 'zai-glm': 'api.z.ai/api/monitor', minimax: 'www.minimax.io/v1/token_plan', deepseek: 'api.deepseek.com/user/balance', kimi: 'api.moonshot.ai/v1/users/me/balance', openrouter: 'openrouter.ai/api/v1/key', 'vercel-ai-gateway': 'ai-gateway.vercel.sh/v1/credits', 'anthropic-api-key': '-', 'openai-api-key': '-' };
try {
  const rec = await until('daemon', () => JSON.parse(readFileSync(`${run}/h/run/daemon.json`, 'utf8')) as { port: number }); const token = await until('token', () => readFileSync(`${run}/h/state/gate/admin-token`, 'utf8').trim()); await Bun.sleep(1500);
  const call = async (method: string, path: string, body?: unknown): Promise<any> => { const r = await fetch(`http://127.0.0.1:${rec.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(method === 'GET' ? {} : { 'x-ferretry-request-id': crypto.randomUUID() }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const t = await r.text(); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 300)}`); return t === '' ? {} : JSON.parse(t); };
  const presets = (await call('GET', '/v1/logins/presets')).presets as any[];
  const asked = (host: string, since: number) => readFileSync(ASKED, 'utf8').split('\n').filter(l => l.includes(` ${host}`)).map(l => Number(l.split(' ')[0]) - since).filter(ms => ms >= 0);
  const shows = async (id: string) => { const row = (await call('GET', '/v1/logins')).logins.find((l: any) => l.id === id); const u = row?.usage ?? {}; const p = u.provider; return JSON.stringify({ status: row?.status?.word, five: u.fiveHour?.usedPercent, week: u.weekly?.usedPercent, ...(p === undefined ? {} : { via: p.via, windows: p.windows?.map((w: any) => `${w.label} ${w.usedPercent}`), balance: p.balance?.amount, note: p.note }) }); };
  const add = async (kind: string, id: string): Promise<number> => {
    const change = async (body: object) => { const s = await call('POST', '/v1/logins/changes', body); await call('POST', `/v1/logins/changes/${s.id}/apply`, {}); };
    if (kind === 'claude' || kind === 'codex') {
      await change({ kind: 'login.add', id, harness: kind === 'claude' ? 'claude-code' : 'codex' });
      let flow = await call('POST', '/v1/logins/sign-in', { loginId: id }); const flowId = flow.flowId ?? flow.id ?? flow.flow?.id; if (flowId === undefined) throw new Error(`flow ${JSON.stringify(flow).slice(0, 300)}`);
      const stage = (f: any) => JSON.stringify(f); if (kind === 'claude') { await until('claude link', async () => stage(flow = await call('GET', `/v1/logins/sign-in/${flowId}`)).includes('authorize')); await call('POST', `/v1/logins/sign-in/${flowId}`, { code: 'made-up-code#made-up-state' }); }
      await until(`${kind} signed in`, async () => { flow = await call('GET', `/v1/logins/sign-in/${flowId}`); return /succeeded|signed.in|"complete/.test(stage(flow)); }, 30_000).catch(e => { throw new Error(`${e.message}: ${stage(flow).slice(0, 400)}`); });
      return Date.now();
    }
    const preset = presets.find(p => p.id === kind); if (preset === undefined) throw new Error(`no preset ${kind}`);
    const values: Record<string, string> = {}; for (const v of preset.variables) { if (v.half !== undefined && v.half !== 'claude-code' && preset.halves?.includes('claude-code')) continue; if (v.kind === 'secret') { const name = `MADE_UP_${kind.toUpperCase().replace(/-/g, '_')}`; await call('POST', '/v1/secrets', { name, value: 'sk-example-not-a-key' }).catch(() => undefined); values[v.name] = `\${secret:${name}}`; } else if (v.value !== undefined) values[v.name] = v.value; }
    await change({ kind: 'login.add', id, harness: preset.harness ?? (kind === 'openai-api-key' ? 'codex' : 'claude-code'), ...(preset.halves === undefined ? {} : { halves: [preset.halves[0]] }), store: 'environment', preset: kind, env: values });
    return Date.now();
  };
  const only = process.env.ONLY?.split(',') ?? Object.keys(HOSTS);
  for (const kind of only) {
    try {
      const a = await add(kind, `${kind}-a`); await Bun.sleep(10_000); const alone = asked(HOSTS[kind]!, a - 3000); const later = await shows(`${kind}-a`);
      const b = await add(kind, `${kind}-b`); const first = await shows(`${kind}-b`); await Bun.sleep(3_000); const third = await shows(`${kind}-b`); const page = asked(HOSTS[kind]!, b - 3000);
      console.log(`ROW ${kind} | nobody looks, asked in 10 s: ${alone.length > 0} | first look after it: ${later}`); console.log(`ROW ${kind} | page looks at once, asked: ${page.length > 0} | shows ${first} | 3 s later ${third}`);
    } catch (e) { console.log(`ROW ${kind} | WALK FAILED ${(e as Error).message.slice(0, 600)}`); const p = presets.find(x => x.id === kind); if (p !== undefined) console.log('  preset', JSON.stringify(p).slice(0, 700)); }
  }
  console.log('ALL ASKED', [...new Set(readFileSync(ASKED, 'utf8').split('\n').filter(Boolean).map(l => l.split(' ')[1]))].join(' '));
} catch (e) { console.log('STOPPED', (e as Error).message, (await log.text()).slice(-1200)); }
child.kill('SIGTERM'); await child.exited; console.log('QUOTA DONE', run);
