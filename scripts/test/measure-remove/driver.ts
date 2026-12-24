/** THROWAWAY MEASUREMENT: what removing a login does to a running ferret. Made-up company, made-up keys, loopback provider. */
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startDaemon } from '../two-release/daemon.ts';
import { realDaemonRegistry } from '../two-release/real-release.ts';

const ROOT = resolve(import.meta.dir, '../../..');
const CLAUDE = process.env.M_CLAUDE!;
const CODEX = process.env.M_CODEX!;
const ONLY = (process.env.M_CELLS ?? '').split(',').filter(Boolean);
const T0 = Date.now();
const log = (...parts: unknown[]) =>
  console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── cells ──
interface Cell { id: string; tool: 'claude' | 'codex'; kind: 'signin' | 'key'; act: 'move' | 'remove' | 'none'; r401?: boolean }
const ALL: Cell[] = [
  { id: 'csmv', tool: 'claude', kind: 'signin', act: 'move' },
  { id: 'csrm', tool: 'claude', kind: 'signin', act: 'remove' },
  { id: 'ckmv', tool: 'claude', kind: 'key', act: 'move' },
  { id: 'ckrm', tool: 'claude', kind: 'key', act: 'remove' },
  { id: 'xsmv', tool: 'codex', kind: 'signin', act: 'move' },
  { id: 'xsrm', tool: 'codex', kind: 'signin', act: 'remove' },
  { id: 'xkmv', tool: 'codex', kind: 'key', act: 'move' },
  { id: 'xkrm', tool: 'codex', kind: 'key', act: 'remove' },
  // extra: the provider refuses the held token once (401), as when it runs out. Control: nothing removed.
  { id: 'xsctl', tool: 'codex', kind: 'signin', act: 'none', r401: true },
  { id: 'xsold', tool: 'codex', kind: 'signin', act: 'remove', r401: true },
  { id: 'xsmvo', tool: 'codex', kind: 'signin', act: 'move', r401: true },
  { id: 'csctl', tool: 'claude', kind: 'signin', act: 'none', r401: true },
  { id: 'csold', tool: 'claude', kind: 'signin', act: 'remove', r401: true },
];
const cells = ALL.filter(c => ONLY.length === 0 || ONLY.includes(c.id));
const loginOf = (c: Cell) => `acme-${c.id}`;
const spareOf = (c: Pick<Cell, 'tool' | 'kind'>) => `spare-${c.tool}-${c.kind}`;
const secretOf = (login: string) => `KEY_${login.toUpperCase().replaceAll('-', '_')}`;

// ── the made-up provider ──
const jwt = (login: string, n = 0) => {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const claims = { login, n, email: `${login}@example.com`, exp: Math.floor(Date.now() / 1000) + 9 * 86400, iat: Math.floor(Date.now() / 1000),
    'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: `acct-${login}`, chatgpt_user_id: `user-${login}` } };
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(claims)}.c2ln`;
};
const who = (h: Headers): string => {
  const raw = (h.get('authorization') ?? h.get('x-api-key') ?? '').replace(/^Bearer /u, '');
  if (raw === '') return 'NO-KEY';
  if (raw.startsWith('acme-test-0000-')) return raw.slice(15);
  if (raw.startsWith('acme-fake-access-')) return raw.slice(17);
  try { const c = JSON.parse(Buffer.from(raw.split('.')[1]!, 'base64url').toString()); return `${c.login}${c.n ? `(renewed ${c.n})` : ''}`; } catch { return 'UNKNOWN'; }
};
interface Seen { at: number; tool: string; mark: string; step: string; login: string; status: number }
const seen: Seen[] = [];
const other: Record<string, number> = {};
const gates = new Map<string, { open: () => void; wait: Promise<void> }>();
const gate = (cell: string) => {
  let g = gates.get(cell);
  if (!g) { let open = () => {}; const wait = new Promise<void>(r => (open = r)); g = { open, wait }; gates.set(cell, g); }
  return g;
};
const refused401 = new Set<string>();
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b as { text?: string }).text ?? '').join('\n') : '';
/** Ferretry may put a person's words in a file and tell the agent to read it: the company reads that file as the agent would. */
const lastMark = (t: string) => {
  let all = t;
  for (const m of t.matchAll(/(\/\S+\.md)/gu)) if (/\/(turns|channel)\//u.test(m[1]!)) try { all += '\n' + readFileSync(m[1]!, 'utf8'); } catch { /* not a file */ }
  return [...all.matchAll(/MARK-([a-z]+)-([A-Z0-9]+)/gu)].at(-1);
};
const sse = (events: AsyncGenerator<{ type: string; [k: string]: unknown }>) =>
  new Response(new ReadableStream({
    async start(ctl) {
      const enc = new TextEncoder();
      try { for await (const e of events) ctl.enqueue(enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)); ctl.close(); } catch { /* the client went away */ }
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
let serial = 0;

async function* claudeStream(model: string, text: string, opt: { hold?: string; tool?: boolean }) {
  const id = `msg_${++serial}`;
  yield { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } };
  yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
  yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } };
  if (opt.hold) {
    const g = gate(opt.hold); let open = false; void g.wait.then(() => (open = true));
    while (!open) { await sleep(1000); yield { type: 'ping' }; }
  }
  yield { type: 'content_block_stop', index: 0 };
  if (opt.tool) {
    yield { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: `toolu_${serial}`, name: 'Bash', input: {} } };
    yield { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'echo tool-ran', description: 'Say a word' }) } };
    yield { type: 'content_block_stop', index: 1 };
  }
  yield { type: 'message_delta', delta: { stop_reason: opt.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } };
  yield { type: 'message_stop' };
}
async function* codexStream(text: string, opt: { hold?: string; tool?: { name: string; args: unknown } }) {
  const n = ++serial; const r = { id: `resp_${n}`, object: 'response', created_at: 1, model: 'acme-model' };
  yield { type: 'response.created', response: { ...r, status: 'in_progress', output: [] } };
  const item = { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
  yield { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } };
  yield { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text };
  if (opt.hold) {
    const g = gate(opt.hold); let open = false; void g.wait.then(() => (open = true));
    while (!open) { await sleep(1000); yield { type: 'response.in_progress', response: { ...r, status: 'in_progress', output: [] } }; }
  }
  yield { type: 'response.output_item.done', output_index: 0, item };
  const output: unknown[] = [item];
  if (opt.tool) {
    const call = { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: opt.tool.name, arguments: JSON.stringify(opt.tool.args), status: 'completed' };
    yield { type: 'response.output_item.done', output_index: 1, item: call }; output.push(call);
  }
  yield { type: 'response.completed', response: { ...r, status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
}
const provider = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 255,
  async fetch(request) {
    const url = new URL(request.url); const login = who(request.headers);
    const count = () => { const k = `${request.method} ${url.pathname} as ${login}`; other[k] = (other[k] ?? 0) + 1; };
    if (request.method === 'POST' && url.pathname.endsWith('/oauth/token')) {
      const body = await request.text(); const m = /acme-refresh-([a-z-]+)/u.exec(body)?.[1] ?? 'unknown';
      seen.push({ at: Date.now(), tool: 'codex', mark: m, step: 'RENEW', login: m, status: 200 }); log('provider: token renewal asked by', m);
      return Response.json({ id_token: jwt(m, 1), access_token: jwt(m, 1), refresh_token: `acme-refresh-${m}` });
    }
    if (request.method !== 'POST' || !(url.pathname.endsWith('/messages') || url.pathname.endsWith('/responses'))) {
      count();
      if (url.pathname.endsWith('/accounts/check')) {
        const name = login.replace(/\(.*/u, '');
        const origin = 'https://chatgpt.com';
        const id = `acct-${name}`;
        return Response.json({ accounts: [{ id, account_id: id, name: 'Acme', plan_type: 'pro', structure: 'personal', profile_picture_url: null, is_deactivated: false, can_access_with_session: true, sso_connection_name: null, is_fedramp_compliant_workspace: false, workspace_backend_origin: origin, account_routing_override: 'us', account_user_role: 'account-owner' }], default_account_id: id, account_ordering: [id] });
      }
      if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
      return Response.json({ error: { type: 'not_found', message: 'no such page' } }, { status: 404 });
    }
    const body = (await request.json()) as any;
    const isClaude = url.pathname.endsWith('/messages'); const tool = isClaude ? 'claude' : 'codex';
    let mark: RegExpMatchArray | undefined; let toolBack = false; let main = true;
    if (isClaude) {
      main = Array.isArray(body.tools) && body.tools.length > 3;
      const last = body.messages.filter((m: any) => m.role === 'user').at(-1);
      toolBack = Array.isArray(last?.content) && last.content.some((b: any) => b.type === 'tool_result');
      for (const m of [...body.messages].reverse()) if (m.role === 'user' && (mark = lastMark(textOf(m.content)))) break;
    } else {
      const input = Array.isArray(body.input) ? body.input : [];
      toolBack = String(input.at(-1)?.type ?? '').endsWith('_output');
      for (const m of [...input].reverse()) if (m.role === 'user' && (mark = lastMark(textOf(m.content)))) break;
    }
    if (!main || !mark) {
      count();
      if (isClaude) return body.stream ? sse(claudeStream(body.model, 'ok', {})) : Response.json({ id: `msg_${++serial}`, type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
      return sse(codexStream('ok', {}));
    }
    const [, cell, step] = mark as unknown as [string, string, string];
    const key = `${cell}-${step}`;
    const note = (what: string, status = 200) => { seen.push({ at: Date.now(), tool, mark: cell, step: what, login, status }); log(`provider: ${tool} ${cell} ${what} signed as ${login} -> ${status}`); };
    if (login === 'NO-KEY' || login === 'UNKNOWN') { note(step, 401); return Response.json({ type: 'error', error: { type: 'authentication_error', message: 'no key' } }, { status: 401 }); }
    if ((step === 'R401' || step === 'LATER') && !login.includes('renewed')) { refused401.add(key); note(step, 401); return Response.json({ error: { type: 'authentication_error', message: 'token expired', code: 'token_expired' } }, { status: 401 }); }
    if (step === 'T1' && !toolBack) {
      note('T1-open');
      if (isClaude) return sse(claudeStream(body.model, `WORKING-${key} `, { hold: cell, tool: true }));
      const names: string[] = (body.tools ?? []).map((t: any) => t.name ?? t.type); const name = ['exec_command', 'shell_command', 'shell'].find(n => names.includes(n)) ?? 'shell';
      const args = name === 'exec_command' ? { cmd: 'echo tool-ran' } : name === 'shell_command' ? { command: 'echo tool-ran' } : { command: ['bash', '-lc', 'echo tool-ran'] };
      return sse(codexStream(`WORKING-${key} `, { hold: cell, tool: { name, args } }));
    }
    note(toolBack ? `${step}-after-tool` : step);
    return sse(isClaude ? claudeStream(body.model, `ANSWER-${key}`, {}) : codexStream(`ANSWER-${key}`, {}));
  },
});
const P = `http://127.0.0.1:${provider.port}`;

// ── the PATH of the daemon and its panes ──
const base = mkdtempSync(join(tmpdir(), 'm-')); const bin = join(base, 'bin'); mkdirSync(bin);
const personHome = join(base, 'person'); mkdirSync(personHome);
for (const t of 'tmux bash sh sed cat date mkdir sleep env tr head dd stty which git ps grep rg ls uname rm mv cp ln chmod mktemp jq printf test id tput tail wc sort cut awk find readlink realpath dirname basename touch true false echo getconf tar kill pgrep hostname tty xargs tee uniq stat'.split(' ')) {
  const f = Bun.which(t); if (f) symlinkSync(f, join(bin, t));
}
const tmuxBin = Bun.which('tmux')!; const bunBin = process.execPath;
// Nothing may leave this computer: every address but loopback goes to a closed port.
const seal = `export HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 http_proxy=http://127.0.0.1:9 NO_PROXY=127.0.0.1 no_proxy=127.0.0.1\n`;
const wrapper = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
wrapper('claude', `${seal}export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\nexec '${CLAUDE}' "$@"`);
wrapper('codex', `${seal}export CODEX_REFRESH_TOKEN_URL_OVERRIDE=${P}/oauth/token\nexec '${CODEX}' "$@"`);
wrapper('fy', `exec '${bunBin}' '${join(ROOT, 'packages/cli/bin/fy.ts')}' "$@"`);
process.env.PATH = bin; process.env.HOME = personHome;
for (const k of Object.keys(process.env)) if ((k.startsWith('FY_') && !/^FY_(MODEL_CATALOG|LOCAL_MODELS|UPDATE_CHECK)$/u.test(k)) || k === 'TMUX' || k === 'TMUX_PANE' || /^(ANTHROPIC|OPENAI|CLAUDE|CODEX)_/u.test(k)) delete process.env[k];
Object.assign(process.env, { FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_UPDATE_CHECK: 'off', LANG: 'C.UTF-8', TERM: 'xterm-256color' });

const put = (home: string, rel: string, text: string) => { const f = join(home, rel); mkdirSync(join(f, '..'), { recursive: true, mode: 0o700 }); writeFileSync(f, text, { mode: 0o600 }); };
const signInFile = (home: string, login: string, tool: string) => join(home, 'state/logins/credentials', login, tool === 'claude' ? '.credentials.json' : 'auth.json');
const seed = async (home: string) => {
  put(home, 'config/plugins.yaml', 'plugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n');
  put(home, 'config/runtimes.yaml', 'defaultRuntime: idle-default\nautoResume: false\n');
  put(home, 'config/harness-claude-code.yaml', 'permissionMode: skip\nchannels: false\nhostHistory: false\n');
  put(home, 'config/endpoints/acme.yaml', `label: Acme AI\nsummary: A made-up provider.\ndocs: https://example.com/docs\nverified: '2026-12-01'\nclaude:\n  env:\n    ANTHROPIC_BASE_URL:\n      value: ${P}\n    ANTHROPIC_AUTH_TOKEN:\n      secretName: ACME_API_KEY\ncodex:\n  env:\n    ACME_API_KEY:\n      secretName: ACME_API_KEY\n  codexProvider:\n    id: acme\n    name: Acme AI\n    baseUrl: ${P}/v1\n    keyVariable: ACME_API_KEY\n    model: acme-model\ntest:\n  kind: none\n  reason: Made up.\nquota:\n  source: transcript-pricing\n  note: Made up.\n`);
  const codexCommon = `  model: acme-model\n  check_for_update_on_startup: false\n  analytics:\n    enabled: false\n`;
  put(home, 'config/claude-code/settings/cl-signin.yaml', `settings:\n  env:\n    ANTHROPIC_BASE_URL: ${P}\n`);
  put(home, 'config/codex/settings/cx-signin.yaml', `settings:\n${codexCommon}  chatgpt_base_url: ${P}/backend-api/\n  model_provider: acmesub\n  model_providers:\n    acmesub:\n      name: Acme sign-in\n      base_url: ${P}/v1\n      wire_api: responses\n      requires_openai_auth: true\n      supports_websockets: false\n`);
  put(home, 'config/codex/settings/cx-key.yaml', `settings:\n${codexCommon}  model_provider: acme\n  model_providers:\n    acme:\n      name: Acme AI\n      base_url: ${P}/v1\n      wire_api: responses\n      env_key: ACME_API_KEY\n      supports_websockets: false\n`);
  put(home, 'config/profiles/claude-signin.yaml', 'contents:\n  - settings/cl-signin\n');
  put(home, 'config/profiles/claude-key.yaml', 'contents: []\n');
  put(home, 'config/profiles/codex-signin.yaml', 'contents:\n  - settings/cx-signin\n');
  put(home, 'config/profiles/codex-key.yaml', 'contents:\n  - settings/cx-key\n');
  const login = (id: string, tool: 'claude' | 'codex', kind: 'signin' | 'key') => {
    if (kind === 'key') {
      const env = tool === 'claude' ? `  ANTHROPIC_BASE_URL: ${P}\n  ANTHROPIC_AUTH_TOKEN: \${secret:${secretOf(id)}}\n` : `  ACME_API_KEY: \${secret:${secretOf(id)}}\n`;
      put(home, `config/logins/${id}.yaml`, `harness: ${tool === 'claude' ? 'claude-code' : tool}\nstore: environment\npreset: acme\nenv:\n${env}${tool === 'codex' ? `codexProvider:\n  id: acme\n  name: Acme AI\n  baseUrl: ${P}/v1\n  keyVariable: ACME_API_KEY\n  model: acme-model\n` : ''}`);
      return;
    }
    put(home, `config/logins/${id}.yaml`, `harness: ${tool === 'claude' ? 'claude-code' : tool}\nstore: ferretry\n`);
    const file = signInFile(home, id, tool); mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
    chmodSync(join(home, 'state/logins'), 0o700); chmodSync(join(home, 'state/logins/credentials'), 0o700);
    writeFileSync(file, JSON.stringify(tool === 'claude'
      ? { claudeAiOauth: { accessToken: `acme-fake-access-${id}`, refreshToken: `acme-refresh-${id}`, expiresAt: Date.now() + 9 * 86400_000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }
      : { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt(id), access_token: jwt(id), refresh_token: `acme-refresh-${id}`, account_id: `acct-${id}` }, last_refresh: new Date().toISOString() }), { mode: 0o600 });
  };
  for (const c of cells) { login(loginOf(c), c.tool, c.kind); put(home, `config/runtimes/run-${c.id}.yaml`, `login: ${loginOf(c)}\nprofile: ${c.tool}-${c.kind}\n`); }
  for (const tool of ['claude', 'codex'] as const) for (const kind of ['signin', 'key'] as const) {
    login(spareOf({ tool, kind }), tool, kind); put(home, `config/runtimes/idle-${tool}-${kind}.yaml`, `login: ${spareOf({ tool, kind })}\nprofile: ${tool}-${kind}\n`);
  }
  put(home, 'config/runtimes/idle-default.yaml', `login: ${spareOf({ tool: 'claude', kind: 'key' })}\nprofile: claude-key\n`);
};

const daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, { version: '5.0.0', seed });
const home = daemon.home; const token = await daemon.adminToken();
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${daemon.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json };
};
const short = (t: string, n = 420) => t.replaceAll(/\s+/gu, ' ').slice(0, n);
const socket = `${home}/state/terminals/tmux.sock`;
const tmux = (...a: string[]) => Bun.spawnSync([tmuxBin, '-S', socket, ...a]).stdout.toString();
const paneOf = (ferret: string) => {
  const rows = tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name} #{pane_pid}').trim().split('\n');
  const row = rows.find(r => r.includes(ferret)); return row?.split(' ')[0];
};
const pane = (ferret: string, lines = 200) => { const p = paneOf(ferret); return p ? tmux('capture-pane', '-p', '-J', '-S', `-${lines}`, '-t', p) : '(no pane)'; };
const tail = (t: string, n = 14) => t.split('\n').map(l => l.trimEnd()).filter(l => l !== '').slice(-n).map(l => `      | ${l}`).join('\n');
const state = async (f: string) => { const v = (await api('GET', `/v1/ferrets/${f}`)).json; return { state: v?.state as string, runtime: v?.runtime as string, login: v?.login as string }; };
const until = async (ms: number, met: () => boolean | Promise<boolean>) => { const end = Date.now() + ms; while (Date.now() < end) { if (await met()) return true; await sleep(400); } return false; };
const hit = (cell: string, step: string, from = 0, status = 200) => seen.find(s => s.mark === cell && s.step === step && s.at >= from && s.status === status);
const result: Record<string, Record<string, unknown>> = {};
const R0 = (id: string, t: string) => { result[id]!.startSaid = t; };
const disk = (c: Cell, ferret: string) => {
  const at = join(home, 'state/codex/agent-homes', ferret, 'auth.json');
  let link = 'n/a'; if (c.tool === 'codex') { try { const s = lstatSync(at); link = s.isSymbolicLink() ? `link -> …/${readlinkSync(at).split('/').slice(-3).join('/')}` : 'a file'; } catch { link = 'absent'; } }
  return { loginFile: existsSync(join(home, 'config/logins', `${loginOf(c)}.yaml`)), savedSignIn: c.kind === 'signin' ? existsSync(signInFile(home, loginOf(c), c.tool)) : 'n/a', ferretHomeLink: link, runtimeFile: existsSync(join(home, `config/runtimes/run-${c.id}.yaml`)) };
};
const send = async (ferret: string, cell: string, step: string) => {
  const from = Date.now();
  const r = await api('POST', `/v1/ferrets/${ferret}/send`, { message: `Please answer MARK-${cell}-${step} in one word.` });
  const said = { status: r.status, disposition: r.json?.disposition ?? short(r.text, 200) };
  const reached = await until(60_000, () => seen.some(s => s.mark === cell && s.step === step && s.at >= from));
  const shown = reached && (await until(20_000, () => pane(ferret).includes(`ANSWER-${cell}-${step}`)));
  const asks = seen.filter(s => s.mark === cell && s.step === step && s.at >= from).map(s => `${s.login}:${s.status}`);
  if (!shown) log(`${cell} ${step}: NOT ANSWERED; pane:\n${tail(pane(ferret))}`);
  return { ...said, reachedProvider: asks, answeredOnScreen: shown, seconds: +((Date.now() - from) / 1000).toFixed(1), ...(await state(ferret)) };
};
const ready = (f: string) => until(60_000, async () => (await state(f)).state === 'idle');

try {
  // the made-up keys, then the owner confirms the files the seed wrote
  for (const id of [...cells.filter(c => c.kind === 'key').map(loginOf), spareOf({ tool: 'claude', kind: 'key' }), spareOf({ tool: 'codex', kind: 'key' })]) {
    const r = await api('POST', '/v1/secrets', { name: secretOf(id), value: `acme-test-0000-${id}` }); if (r.status !== 200) log('secret', id, r.status, short(r.text));
  }
  const cfg = (await api('GET', '/v1/config/status')).json;
  log('config: invalid', cfg?.invalid ?? [], 'pending', (cfg?.pending ?? []).map((p: any) => p.path));
  for (const p of cfg?.pending ?? []) { const r = await api('POST', '/v1/config/confirm', { path: p.path, etag: p.etag }); if (r.status !== 200) log('confirm', p.path, r.status, short(r.text)); }
  const runtimes = (await api('GET', '/v1/runtimes')).json;
  log('runtimes', (runtimes?.runtimes ?? []).map((r: any) => `${r.name}:${r.launch?.available ? 'ok' : (r.launch?.reason ?? '?')}`));

  // ── start all, each into a turn that the provider holds open ──
  const ferrets = new Map<string, string>();
  await Promise.all(cells.map(async (c, i) => {
    await sleep(i * 6000);
    const folder = join(base, `work-${c.id}`); mkdirSync(folder);
    const start = () => api('POST', '/v1/ferrets', { runtime: `run-${c.id}`, folder, mode: 'interactive' });
    let r = await start(); if (r.status === 503) { log(c.id, 'start 503, once more:', short(r.text)); await sleep(5000); r = await start(); }
    const id = r.json?.id as string | undefined; result[c.id] = { start: r.status };
    if (!id) { R0(c.id, short(r.text)); log(c.id, 'START FAILED', r.status, short(r.text)); return; }
    ferrets.set(c.id, id);
    await until(45_000, async () => (await state(id)).state === 'idle'); await sleep(3000);
    const first = await api('POST', `/v1/ferrets/${id}/send`, { message: `Please answer MARK-${c.id}-T1 in one word.` });
    log(c.id, 'first message', first.status, first.json?.disposition ?? short(first.text));
    const open = await until(90_000, () => hit(c.id, 'T1-open') !== undefined);
    log(c.id, 'ferret', id, open ? 'is mid-turn' : `NEVER REACHED THE PROVIDER; pane:\n${tail(pane(id), 30)}`, await state(id));
    if (!open) ferrets.delete(c.id);
  }));

  for (const c of cells) {
    const f = ferrets.get(c.id); if (!f) continue; const R = result[c.id]!;
    log(`════ ${c.id}: ${c.tool} / ${c.kind} / ${c.act} ════`);
    R.before = { ...(await state(f)), disk: disk(c, f), signedAs: hit(c.id, 'T1-open')?.login };
    if (c.act !== 'none') {
      const change = { kind: 'credential.remove', id: loginOf(c), ...(c.act === 'move' ? { switchRuntimes: { [`run-${c.id}`]: spareOf(c) } } : { removeRuntimes: [`run-${c.id}`] }) };
      const staged = await api('POST', '/v1/runtimes/proposals', { change });
      R.sentences = staged.json?.consequences ?? staged.json?.preview?.consequences ?? short(staged.text, 1500);
      const applied = await api('POST', `/v1/runtimes/proposals/${staged.json?.id}/apply`, {});
      R.apply = `${applied.status} ${short(applied.text, 260)}`;
      await sleep(2500);
      R.afterRemoval = { ...(await state(f)), disk: disk(c, f), secretStillStored: c.kind === 'key' ? (await api('GET', '/v1/secrets')).text.includes(secretOf(loginOf(c))) : 'n/a', stillMidTurn: !hit(c.id, 'T1-after-tool') };
    }
    const from = Date.now(); gate(c.id).open();
    const second = await until(60_000, () => seen.some(s => s.mark === c.id && s.step === 'T1-after-tool'));
    const shown = second && (await until(20_000, () => pane(f).includes(`ANSWER-${c.id}-T1`))); await ready(f);
    R.q1_runningTurn = { requestAfterRemoval: seen.filter(s => s.mark === c.id && s.at >= from).map(s => `${s.step} as ${s.login}:${s.status}`), endedOnScreen: shown, ...(await state(f)) };
    if (!shown) log(`${c.id} T1 did not end; pane:\n${tail(pane(f), 25)}`);
    R.q2_nextMessage = await send(f, c.id, 'NEXT'); await ready(f);
    if (c.r401) {
      const at = Date.now();
      if (c.tool === 'claude') { // another program on this login renewed the saved sign-in (the real address for a renewal cannot be reached here)
        const file = signInFile(home, loginOf(c), 'claude'); const v = JSON.parse(readFileSync(file, 'utf8')); v.claudeAiOauth.accessToken = `acme-fake-access-${loginOf(c)}-renewed`; v.claudeAiOauth.expiresAt = Date.now() + 9 * 86400_000; writeFileSync(file, JSON.stringify(v), { mode: 0o600 });
      }
      R.q2b_tokenRanOut = await send(f, c.id, 'R401');
      await sleep(3000); R.q2b_wire = seen.filter(s => s.mark === c.id || s.mark === loginOf(c)).filter(s => s.at >= at).map(s => `${s.step} as ${s.login}:${s.status}`); R.q2b_pane = tail(pane(f), 10);
      R.q2b_then = await send(f, c.id, 'LATER');
      if (c.act === 'none') continue;
    }
    // Restart CLI, exactly what the app sends: a move onto the runtime the ferret already has.
    const now = await state(f);
    const restart = await api('POST', `/v1/ferrets/${f}/move`, { agent: now.runtime ?? `run-${c.id}`, allowContextDowngrade: false, forceInflight: false });
    await ready(f);
    R.q3_restart = { asked: now.runtime, status: restart.status, said: restart.status === 200 ? 'ok' : short(restart.text), after: await state(f), disk: disk(c, f) };
    R.q3_messageAfterRestart = await send(f, c.id, 'AFTER');
    if (restart.status !== 200) {
      await ready(f); const stop = await api('POST', `/v1/ferrets/${f}/stop`, {}); await until(30_000, async () => (await state(f)).state === 'stopped');
      const resume = await api('POST', `/v1/ferrets/${f}/resume`, {});
      R.q3_stopThenResume = { stop: stop.status, resume: resume.status, said: short(resume.text), after: await state(f) };
      const moved = await api('POST', `/v1/ferrets/${f}/move`, { agent: `idle-${c.tool}-${c.kind}`, allowContextDowngrade: false, forceInflight: false });
      R.q3_moveToAnotherRuntime = { status: moved.status, said: moved.status === 200 ? 'ok' : short(moved.text) };
      if (moved.status === 200) { await ready(f); R.q3_messageAfterMove = await send(f, c.id, 'MOVED'); }
    }
  }
} catch (error) {
  log('DRIVER ERROR', error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  for (const [cell, r] of Object.entries(result)) { console.log(`\n### ${cell}`); for (const [k, v] of Object.entries(r)) if (k !== 'apply' || !String(v).startsWith('200')) console.log(`${k}: ${(typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 700)}`); }
  const lines = (() => { try { return readFileSync(join(home, 'logs/fyd.log'), 'utf8').split('\n').filter(l => /"level":"(warn|error)"|WARN|ERROR/iu.test(l)); } catch { return []; } })();
  console.log('\nfyd.log warnings (last 25)\n' + lines.filter(l => /auth|sign-in|credential|move|revive|codex/iu.test(l)).slice(-6).map(l => l.slice(0, 260)).join('\n'));
  Bun.spawnSync([tmuxBin, '-S', socket, 'kill-server']); await sleep(1500);
  await Promise.race([daemon.stop(), sleep(20_000)]); provider.stop(true); rmSync(base, { recursive: true, force: true });
  console.log(`\nMEASURE DONE cells=${Object.keys(result).length} requests=${seen.length}`);
  process.exit(0);
}
