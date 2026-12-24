/** THROWAWAY: which answer of "accounts/check" does the real Codex accept from a made-up company? */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const t = `${enc({ alg: 'none' })}.${enc({ email: 'a@example.com', exp: Math.floor(Date.now() / 1000) + 777777, 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: 'acct-1', chatgpt_user_id: 'user-1' } })}.c2ln`;
const V: Record<string, unknown> = { omitted: undefined, empty: '', none: 'none', def: 'default', us: 'us', acct: 'acct-1', chatgpt: 'chatgpt', url: 'https://chatgpt.com', num: 1, obj: {}, tru: true, personal: 'personal', uuid: crypto.randomUUID() };
for (const [name, value] of Object.entries(V)) for (const origin of ['https://chatgpt.com']) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new URL(r.url).pathname.endsWith('/accounts/check') ? Response.json({ accounts: [{ id: 'acct-1', name: 'Acme', plan_type: 'pro', structure: 'personal', profile_picture_url: null, is_deactivated: false, workspace_backend_origin: origin, ...(value === undefined ? {} : { account_routing_override: value }) }], default_account_id: 'acct-1', account_ordering: ['acct-1'] }) : new Response('{}', { status: 404 }) });
  const home = mkdtempSync(join(tmpdir(), 'cx-'));
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: t, access_token: t, refresh_token: 'r', account_id: 'acct-1' }, last_refresh: new Date().toISOString() }), { mode: 0o600 });
  writeFileSync(join(home, 'config.toml'), `chatgpt_base_url = "http://127.0.0.1:${server.port}/backend-api/"\nmodel="m"\nmodel_provider="a"\n[model_providers.a]\nname="a"\nbase_url="http://127.0.0.1:${server.port}/v1"\nwire_api="responses"\nrequires_openai_auth=true\n[analytics]\nenabled=false\n`);
  const child = Bun.spawn([process.env.M_CODEX!, 'app-server'], { env: { CODEX_HOME: home, HOME: home, PATH: process.env.PATH! }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
  const say = (m: unknown) => { child.stdin.write(`${JSON.stringify(m)}\n`); child.stdin.flush(); };
  say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'probe', version: '1' } } }); say({ method: 'initialized' }); say({ id: 2, method: 'account/read', params: {} });
  let out = ''; const timer = setTimeout(() => child.kill(), 12000);
  for await (const c of child.stdout) { out += new TextDecoder().decode(c); if (/"id":2/u.test(out)) break; }
  clearTimeout(timer); child.kill(); await child.exited; server.stop(true);
  console.log('PROBE', name, out.split('\n').find(l => l.includes('"id":2'))?.slice(0, 300) ?? 'no answer');
}
process.exit(0);
