/**
 * importwalk.ts <treeKey> — owner-1222/import-walk.md: a MADE-UP host setup of the shape of the owner's (~/.claude, ~/.claude.json, ~/.codex), imported the
 * way a person does (`fy daemon import claude|codex`), then a ferret on each runtime it makes + a built-in profile; for each item, what the real program
 * (Claude Code UT_CC_BIN, Codex UT_CODEX_BIN) really RECEIVED, seen in the made-up model server's recorded requests, in a tool call it made, or in its own process.
 * Never prints a secret value (only set / not set).
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, U, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.argv[2] as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const cxBin = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const cb = process.env.UT_CBIN_NEW as string;
const RAW = join(U, 'requests.jsonl');
const HOOKLOG = join(U, 'hooks.log');
const STATUSLOG = join(U, 'statusline.log');
const SECRET = `sk-made-up-${crypto.randomUUID()}`;
const out = (line: string): void => { console.log(line); };

// ── the made-up model server (Claude: /v1/messages, Codex: /v1/responses). Records every request; scripts tool calls per ferret.
interface Rec { at: number; api: 'claude' | 'codex'; key: string; model: string; system: string; tools: string[]; text: string; toolResults: string[]; extra: string }
const recs: Rec[] = [];
const step: Record<string, number> = {};
const resLen: Record<string, number> = {};
const ptrOf: Record<string, number> = {};
const lastCall: Record<string, { name: string; input: Record<string, unknown> }> = {};
const stepResults: Record<string, string[]> = {};
const flat = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));
const turnPath = /\/[A-Za-z0-9_.\/-]*\/turns\/turn-\d+\.md/;
const keyOf = (text: string): string => { const p = text.match(turnPath); if (p !== null && existsSync(p[0])) { const m = readFileSync(p[0], 'utf8').match(/WALKPROBE (\S+)/); if (m !== null) return m[1] as string; } return ''; };
const MCPNAME = /walk[_-]?ping/i;
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    let body: any = {};
    try { body = JSON.parse(text); } catch { body = {}; }
    const isCodex = url.pathname.includes('/responses');
    if (!isCodex) return claude(body);
    return codex(body);
  },
});

const sse = (events: [string, unknown][]): Response => new Response(events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

function claude(body: any): Response {
  const msgs: any[] = body.messages ?? [];
  const all = flat(msgs);
  const all0 = all;
  const key = keyOf(all) || '(side)';
  const toolNames: string[] = (body.tools ?? []).map((t: any) => String(t.name));
  const system = flat(body.system ?? '');
  const results: string[] = [];
  for (const m of msgs) if (Array.isArray(m.content)) for (const c of m.content) if (c?.type === 'tool_result') results.push(flat(c.content).slice(0, 400));
  const stream = body.stream === true;
  appendFileSync(RAW, `${JSON.stringify({ at: Date.now(), api: 'claude', key, model: body.model, stream, tools: toolNames, thinking: body.thinking, output_config: body.output_config, system: system.slice(0, 200000), messages: all.slice(0, 400000) })}\n`);
  recs.push({ at: Date.now(), api: 'claude', key, model: String(body.model), system, tools: toolNames, text: all, toolResults: results, extra: flat({ thinking: body.thinking, output_config: body.output_config }) });
  const message = { id: `msg_${recs.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
  if (!stream) return Response.json({ ...message, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
  // the script: only for the ferret's own turns (a request with tools and a known key)
  const done = results.length;
  let call: { name: string; input: Record<string, unknown> } | undefined;
  if (key !== '(side)' && toolNames.length > 0) {
    const mcp = toolNames.find(n => MCPNAME.test(n));
    const all = flat(body.system ?? '') + all0;
    const skill = toolNames.find(n => n === 'Skill');
    const task = toolNames.find(n => n === 'Task' || n === 'Agent');
    const slots: (() => { name: string; input: Record<string, unknown> } | undefined)[] = [
      () => ({ name: 'Bash', input: { command: 'echo "PLAIN=$WALK_PLAIN_VAR"; if [ -n "$WALK_SECRET_TOKEN" ]; then echo SECRETVAR=set; else echo SECRETVAR=not-set; fi; echo "SETTINGSENV=$WALK_FROM_SETTINGS"', description: 'env' } }),
      () => ({ name: 'Bash', input: { command: 'touch ./walk-denied-file && echo TOUCH-RAN', description: 'denied?' } }),
      () => ({ name: 'Bash', input: { command: 'echo allowed-echo-ran', description: 'allowed?' } }),
      () => (mcp === undefined && all.includes('mcp__walk-mcp__walk_ping') && toolNames.includes('ToolSearch') ? { name: 'ToolSearch', input: { query: 'select:mcp__walk-mcp__walk_ping', max_results: 1 } } : undefined),
      () => (mcp === undefined ? undefined : { name: mcp, input: {} }),
      () => (skill === undefined ? undefined : { name: 'Skill', input: { skill: 'walk-skill-one' } }),
      () => (skill === undefined ? undefined : { name: 'Skill', input: { skill: 'walk-skill-two' } }),
      () => (skill === undefined ? undefined : { name: 'Skill', input: { skill: 'walk-cmd' } }),
      () => (task === undefined ? undefined : { name: task, input: { description: 'walk agent', prompt: 'say hi', subagent_type: 'walk-agent' } }),
    ];
    // a new step only when the request is a continuation (one more tool result than the last time)
    const seenRes = (resLen[key] ?? -1);
    if (results.length > seenRes) {
      resLen[key] = results.length;
      let ptr = ptrOf[key] ?? 0;
      while (ptr < slots.length && call === undefined) { call = (slots[ptr] as () => typeof call)(); ptr++; }
      ptrOf[key] = ptr;
      if (call !== undefined) lastCall[key] = call; else delete lastCall[key];
    } else call = lastCall[key];
  }
  const stopReason = call === undefined ? 'end_turn' : 'tool_use';
  const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
  if (call === undefined) {
    ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok done' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }]);
  } else {
    ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_w${done}`, name: call.name, input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }]);
  }
  ev.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]);
  if (key !== '(side)') stepResults[key] = results;
  return sse(ev);
}

function codex(body: any): Response {
  const input: any[] = body.input ?? [];
  const all = flat(input);
  const key = keyOf(all) || '(side)';
  const tools: any[] = body.tools ?? [];
  const toolNames = tools.flatMap(t => (Array.isArray(t.tools) ? [String(t.name ?? t.type), ...t.tools.map((n: any) => `${String(t.name)}/${String(n.name)}`)] : [String(t.name ?? t.type)]));
  const results: string[] = [];
  for (const it of input) if (it?.type === 'function_call_output') results.push(flat(it.output).slice(0, 400));
  appendFileSync(RAW, `${JSON.stringify({ at: Date.now(), api: 'codex', key, model: body.model, tools: toolNames, reasoning: body.reasoning, service_tier: body.service_tier, instructions: flat(body.instructions).slice(0, 200000), input: all.slice(0, 400000) })}\n`);
  recs.push({ at: Date.now(), api: 'codex', key, model: String(body.model), system: flat(body.instructions), tools: toolNames, text: all, toolResults: results, extra: flat({ reasoning: body.reasoning, service_tier: body.service_tier }) });
  const done = results.length;
  const shell = tools.find(t => t.name === 'shell' || t.name === 'exec_command' || t.name === 'shell_command' || t.name === 'local_shell');
  const mcpNs = tools.find(t => Array.isArray(t.tools) && t.tools.some((n: any) => MCPNAME.test(String(n.name))));
  const mcpFlat = tools.find(t => MCPNAME.test(String(t.name)));
  const mcp = mcpFlat ?? (mcpNs === undefined ? undefined : { name: (mcpNs.tools.find((n: any) => MCPNAME.test(String(n.name))) as any).name, namespace: mcpNs.name });
  const cmd = (n: number): string => [
    'echo "PLAIN=$WALK_PLAIN_VAR"; if [ -n "$WALK_SECRET_TOKEN" ]; then echo SECRETVAR=set; else echo SECRETVAR=not-set; fi',
    'touch ./walk-denied-file && echo WRITE-RAN || echo WRITE-FAILED',
    `(exec 3<>/dev/tcp/127.0.0.1/${server.port} && echo NET-OK) 2>&1 | head -1 || echo NET-FAILED`,
  ][n] ?? '';
  type Call = { name: string; args: unknown; namespace?: string };
  const planned: Call[] = [];
  if (key !== '(side)') {
    if (shell !== undefined) for (let n = 0; n < 3; n++) planned.push({ name: String(shell.name), args: shell.name === 'shell' ? { command: ['bash', '-lc', cmd(n)] } : shell.name === 'shell_command' ? { command: cmd(n) } : { cmd: cmd(n) } });
    if (mcp !== undefined) planned.push({ name: String(mcp.name), args: {}, ...((mcp as any).namespace === undefined ? {} : { namespace: (mcp as any).namespace }) } as Call);
  }
  const c = planned[done];
  const item = c === undefined
    ? { type: 'message', id: `msg-${recs.length}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok done', annotations: [] }] }
    : { type: 'function_call', id: `fc-${recs.length}`, call_id: `call_${done}`, name: c.name, ...(c.namespace === undefined ? {} : { namespace: c.namespace }), arguments: JSON.stringify(c.args), status: 'completed' };
  const response = { id: `response-${recs.length}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
  const ev: [string, unknown][] = [['response.created', { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }], ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } }]];
  if (c === undefined) ev.push(['response.output_text.delta', { type: 'response.output_text.delta', item_id: (item as any).id, output_index: 0, content_index: 0, delta: 'ok done' }]);
  ev.push(['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }], ['response.completed', { type: 'response.completed', response }]);
  if (key !== '(side)') stepResults[key] = results;
  return sse(ev);
}

// ── the made-up host ───────────────────────────────────────────────────────────────────────────────────────
prepWorld();
const mcpScript = join(import.meta.dir, 'walk-mcp.ts');
const bunPath = process.execPath;
const CL = join(USER_HOME, '.claude');
const CX = join(USER_HOME, '.codex');
const wr = (p: string, t: string, mode = 0o644): void => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, t, { mode }); };
rmSync(CL, { recursive: true, force: true }); rmSync(CX, { recursive: true, force: true }); rmSync(join(USER_HOME, '.claude.json'), { force: true });
wr(join(CL, 'CLAUDE.md'), '# My rules\nWALK-CLAUDEMD-7F3: answer in short lines. Pacific times only.\n');
wr(join(CL, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `made-up-${crypto.randomUUID()}`, refreshToken: `made-up-${crypto.randomUUID()}`, expiresAt: 9999999999999, scopes: ['user:inference'], subscriptionType: 'max' } }), 0o600);
wr(join(CL, 'settings.json'), JSON.stringify({
  model: 'claude-sonnet-4-5', theme: 'dark', alwaysThinkingEnabled: true, includeCoAuthoredBy: false, cleanupPeriodDays: 14, spinnerTipsEnabled: false,
  permissions: { allow: ['Bash(echo:*)'], deny: ['Bash(touch:*)'], defaultMode: 'acceptEdits' },
  env: { WALK_PLAIN_VAR: 'walk-plain-value', WALK_SECRET_TOKEN: SECRET, WALK_FROM_SETTINGS: 'from-claude-settings' },
  statusLine: { type: 'command', command: `echo WALK-STATUSLINE >> ${STATUSLOG}; echo WALK-STATUS` },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo WALK-HOOK-PRETOOL >> ${HOOKLOG}` }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: `echo WALK-HOOK-PROMPT >> ${HOOKLOG}` }] }],
  },
}, null, 2));
wr(join(CL, 'skills', 'walk-skill-one', 'SKILL.md'), '---\nname: walk-skill-one\ndescription: WALK-SKILL1-DESC use when asked about walks\n---\nWALK-SKILL1-BODY: the first skill body.\n');
wr(join(CL, 'skills', 'walk-skill-two', 'SKILL.md'), '---\nname: walk-skill-two\ndescription: WALK-SKILL2-DESC use when asked about runs\n---\nWALK-SKILL2-BODY: the second skill body.\n');
wr(join(CL, 'commands', 'walk-cmd.md'), '---\ndescription: WALK-CMD-DESC a made-up command\n---\nWALK-CMD-BODY: do the made-up thing.\n');
wr(join(CL, 'agents', 'walk-agent.md'), '---\nname: walk-agent\ndescription: WALK-AGENT-DESC a made-up helper\n---\nWALK-AGENT-BODY: you are a made-up helper.\n');
wr(join(USER_HOME, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { emailAddress: 'walk@example.invalid', accountUuid: crypto.randomUUID() }, mcpServers: { 'walk-mcp': { type: 'stdio', command: bunPath, args: [mcpScript, 'walk-mcp'], env: {} } }, projects: { [PROJ]: { hasTrustDialogAccepted: true, allowedTools: [] } } }, null, 2), 0o600);
wr(join(CX, 'AGENTS.md'), '# My Codex rules\nWALK-AGENTSMD-9C1: answer in short lines.\n');
wr(join(CX, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), 0o600);
wr(join(CX, 'config.toml'), `model = "fake-model"
model_reasoning_effort = "high"
approval_policy = "on-request"
sandbox_mode = "read-only"
service_tier = "fast"
check_for_update_on_startup = false
[sandbox_workspace_write]
network_access = true
[mcp_servers.walk-mcp-codex]
command = ${JSON.stringify(bunPath)}
args = [${JSON.stringify(mcpScript)}, "walk-mcp-codex"]
[projects.${JSON.stringify(PROJ)}]
trust_level = "trusted"
[profiles.walkprof]
model = "fake-model"
model_reasoning_effort = "low"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
`);
wr(join(CX, 'skills', 'walk-cx-skill', 'SKILL.md'), '---\nname: walk-cx-skill\ndescription: WALK-CXSKILL-DESC use when asked about codex walks\n---\nWALK-CXSKILL-BODY.\n');
wr(join(CX, 'prompts', 'walk-prompt.md'), 'WALK-CXPROMPT-BODY: a made-up prompt.\n');

// the real programs, pointed at the made-up server by wrappers (independent of what the import carries)
for (const n of ['claude', 'codex']) rmSync(join(BIN, n), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexport ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}\nexport ANTHROPIC_AUTH_TOKEN=made-up-token-for-the-walk\nexec ${JSON.stringify(ccBin)} "$@"\n`, { mode: 0o755 });
writeFileSync(join(BIN, 'codex'), `#!/bin/sh\nexec ${JSON.stringify(cxBin)} -c 'model_provider="walkprov"' -c 'model_providers.walkprov={name="walkprov",base_url="http://127.0.0.1:${server.port}/v1",wire_api="responses"}' "$@"\n`, { mode: 0o755 });
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cb, 'fy'), join(BIN, 'fy'));
if (process.env.UT_SH !== 'dash') { const bash = Bun.which('bash'); if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh')); }
process.env.UT_CBIN = cb;
out(`##### IMPORT WALK tree=${TREE} bin=${cb} claude=${Bun.spawnSync([ccBin, '--version']).stdout.toString().trim()} codex=${Bun.spawnSync([cxBin, '--version']).stdout.toString().trim()}`);

const up = await startDaemon('walk', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
await call('PATCH', '/v1/security', { unlockOnOpen: false });
const F = (args: string[], input?: string) => fy(TREE, args, input);
const show = (r: { out: string; err: string }): string => (r.out + (r.err === '' ? '' : `\n[stderr] ${r.err}`)).trim();

out('\n== STEP 2: THE IMPORT, every sentence it says');
for (const h of ['claude', 'codex']) {
  const r = F(['daemon', 'import', h]);
  out(`--- fy daemon import ${h} -> exit ${r.code}\n${show(r)}`);
}
out('\n== WHAT THE IMPORT MADE');
for (const args of [['runtimes'], ['profile', 'ls'], ['components'], ['login', 'ls']]) out(`--- fy ${args.join(' ')}\n${show(F(args))}`);
if (process.env.UT_STOP_AFTER_IMPORT === '1') { out(show(F(['profile','show','claude-default']))); await stopDaemon('SIGTERM'); server.stop(true); process.exit(0); }

// ── PART 2: a ferret on each runtime; what the real program received ─────────────────────────────────────────
out('\n== STEP 3a: the full sentences the import said (again, untrimmed) are above; layers of the profiles:');
for (const p of ['claude-default', 'codex-default', 'ferretry-claude', 'ferretry-codex']) out(`--- fy profile show ${p}\n${show(F(['profile', 'show', p])).slice(0, 1500)}`);
const rtAdd = (name: string, cred: string, prof: string): void => { const r = F(['runtime', 'add', name, '--login', cred, '--profile', prof, '--yes']); out(`runtime add ${name} (${prof}) -> ${r.code}: ${show(r).replace(/\s+/g, ' ').slice(0, 200)}`); };
rtAdd('claude-bi', 'claude-you', 'ferretry-claude');
rtAdd('codex-bi', 'codex-you', 'ferretry-codex');

const mask = (s: string): string => s.replace(/sk-[A-Za-z0-9-]+/g, 'sk-…').replace(/made-up-[0-9a-f-]+/g, 'made-up-…');
const procInfo = (needle: string, ferret: string): string => {
  const lines: string[] = [];
  for (const d of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const cmd = readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').join(' ');
      if (!cmd.includes(needle) || cmd.includes('importwalk')) continue;
      const env = readFileSync(`/proc/${d}/environ`, 'utf8').split('\0');
      if (!env.some(e => e.includes(ferret))) continue;
      const names = env.map(e => e.split('=')[0] as string).filter(n => /^(WALK|ANTHROPIC|CLAUDE|CODEX|OPENAI|FY_)/.test(n)).sort();
      const walk = env.filter(e => e.startsWith('WALK_')).map(e => `${e.split('=')[0]}=${/SECRET/.test(e) ? '(set)' : e.split('=').slice(1).join('=')}`);
      lines.push(`pid ${d}: ${mask(cmd.split(' -c ').map((p, i) => (i === 0 ? p.slice(0, 160) : p.slice(0, 70))).join(' -c ')).slice(0, 1400)} | env names: ${names.join(',')} | WALK vars: ${walk.join(',') || '(none)'}`);
    } catch { /* gone */ }
  }
  return lines.join('\n   ') || '(process not found)';
};
const dirMarks = (dir: string, marks: string[]): string => {
  if (!existsSync(dir)) return '(no folder)';
  const hit: string[] = [];
  const walk = (d: string, depth: number): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 4) { if (!/^(projects|cache|backups|session-env|shell-snapshots|todos|plans|tasks|sessions|history-pool|node_modules|plugins)$/.test(e.name)) walk(p, depth + 1); }
      else if (e.isFile() && e.size < 400_000) { const t = readFileSync(p, 'utf8'); for (const m of marks) if (t.includes(m)) hit.push(`${m}@${p.slice(dir.length + 1)}`); }
    }
  };
  walk(dir, 0);
  return hit.join(', ') || '(no marker in any file)';
};
const peekFile = join(U, 'peek.log');
let peeking = true;
const peekSeen = new Set<string>();
const peek = (async (): Promise<void> => {
  while (peeking) {
    const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
    for (const sock of socks) {
      const panes = Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid} #{pane_current_command}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
      for (const p of panes) {
        const target = p.split(' ')[0] ?? '';
        const shot = Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, '');
        const key = target + shot;
        if (!peekSeen.has(key)) { peekSeen.add(key); appendFileSync(peekFile, `\n--- ${new Date().toISOString()} ${target} ${p}\n${shot}\n`); }
      }
    }
    await sleep(300);
  }
})();
const MARKS = ['WALK-CLAUDEMD-7F3', 'WALK-AGENTSMD-9C1', 'WALK-SKILL1', 'WALK-SKILL2', 'WALK-CXSKILL', 'WALK-CMD', 'WALK-AGENT', 'WALK-STATUSLINE', 'WALK-HOOK', 'walk-mcp', 'acceptEdits'];

interface Row { rt: string; harness: 'claude-code' | 'codex'; id: string; recs: Rec[]; side: Rec[]; proc: string; disk: string; hooks: string; status: string; results: string[] }
const rows: Row[] = [];
const runtimes: [string, 'claude-code' | 'codex'][] = [['claude-default', 'claude-code'], ['claude-bi', 'claude-code'], ['codex-default', 'codex'], ['codex-bi', 'codex']];
for (const [rt, harness] of runtimes) {
  rmSync(HOOKLOG, { force: true }); rmSync(STATUSLOG, { force: true });
  const t0 = Date.now();
  wr(join(CL, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `made-up-${crypto.randomUUID()}`, refreshToken: `made-up-${crypto.randomUUID()}`, expiresAt: 9999999999999, scopes: ['user:inference'], subscriptionType: 'max' } }), 0o600);
  const started = await call('POST', '/v1/ferrets', { folder: PROJ, harness, runtime: rt, mode: 'auto', name: `w-${rt}`, prompt: `WALKPROBE ${rt} please go` });
  const id = String(started.json?.id ?? '');
  out(`\n== FERRET on ${rt} (${harness}): start HTTP ${started.status} ${started.status === 201 ? id : started.text.slice(0, 300)}`);
  if (id === '') { rows.push({ rt, harness, id, recs: [], side: [], proc: '', disk: '', hooks: '', status: '', results: [] }); continue; }
  let last = 0; let lastAt = Date.now(); let proc = '(not captured)';
  for (let i = 0; i < 160; i++) {
    await sleep(1000);
    const n = recs.filter(r => r.key === rt).length;
    if (n !== last) { last = n; lastAt = Date.now(); }
    if (proc === '(not captured)' && n > 0) proc = procInfo(harness === 'codex' ? 'codex' : '.claude', id);
    if (n > 0 && Date.now() - lastAt > 15_000) break;
  }
  const agentHome = join(HOME, 'state', harness, 'agent-homes', id);
  const mine = recs.filter(r => r.key === rt);
  const side = recs.filter(r => r.at >= t0 && r.key === '(side)');
  rows.push({
    rt, harness, id, recs: mine, side, proc,
    disk: dirMarks(agentHome, MARKS),
    hooks: existsSync(HOOKLOG) ? readFileSync(HOOKLOG, 'utf8').trim().split('\n').join(',') : '(file never written)',
    status: existsSync(STATUSLOG) ? `${readFileSync(STATUSLOG, 'utf8').trim().split('\n').length} line(s)` : '(file never written)',
    results: stepResults[rt] ?? [],
  });
  const row = rows[rows.length - 1] as Row;
  out(`   requests for this ferret: ${mine.length}; side requests: ${side.length}; models asked: ${[...new Set(mine.map(r => r.model))].join(',')}`);
  out(`   process: ${proc}`);
  if (harness === 'codex') { const t = mine[0]?.text ?? ''; const w: string[] = []; for (const re of [/sandbox[_ ]mode[^\\"]{0,120}/i, /approval[_ ]policy[^\\"]{0,140}/i, /filesystem sandboxing[^\\"]{0,200}/i, /network[ _]access[^\\"]{0,100}/i]) { const m = t.match(re); if (m !== null) w.push(m[0].replace(/\s+/g, ' ')); } out(`   the program's own words about permissions (from its first request): ${w.join(' || ') || '(none found)'}`); }
  out(`   on disk in its agent home: ${row.disk}`);
  out(`   hooks log: ${row.hooks}; status line log: ${row.status}`);
  out(`   tool names offered (last request): ${(mine[mine.length - 1]?.tools ?? []).join(',').slice(0, 600)}`);
  out(`   extra (thinking/effort/tier) first request: ${mine[0]?.extra.slice(0, 300) ?? ''}`);
  out(`   tool results the model got: ${row.results.map((r, i) => `[${i + 1}] ${mask(r.replace(/\s+/g, ' ')).slice(0, 260)}`).join(' ')}`);
  await call('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
  await sleep(1500);
}

// ── the table ─────────────────────────────────────────────────────────────────────────────────────────────
const everything = (r: Row): string => r.recs.map(x => `${x.system}\n${x.tools.join(' ')}\n${x.text}`).join('\n') + '\n' + r.results.join('\n');
const sideAll = (r: Row): string => r.side.map(x => `${x.system}\n${x.text}`).join('\n');
const has = (r: Row, re: RegExp): boolean => re.test(everything(r));
const verdict = (r: Row, f: (r: Row) => [boolean | undefined, string]): string => { if (r.id === '') return 'NOT TESTED (no ferret)'; const [ok, how] = f(r); return `${ok === undefined ? 'NOT TESTED' : ok ? 'ARRIVES' : 'DOES NOT'} — ${how}`; };
out('\n\n######## TABLE (item | runtime | verdict — how it was seen)');
const items: [string, string, (r: Row) => [boolean | undefined, string]][] = [
  ['instructions (CLAUDE.md marker)', 'claude-code', r => [has(r, /WALK-CLAUDEMD-7F3/), 'marker word in the requests the model received']],
  ['skill 1', 'claude-code', r => [has(r, /WALK-SKILL1-DESC/) || has(r, /WALK-SKILL1-BODY/), `listed/loaded in the requests; Skill tool offered: ${r.recs.some(x => x.tools.includes('Skill'))}`]],
  ['skill 2', 'claude-code', r => [has(r, /WALK-SKILL2-DESC/) || has(r, /WALK-SKILL2-BODY/), 'listed/loaded in the requests']],
  ['MCP server walk-mcp (its tool answers)', 'claude-code', r => [has(r, /WALK-MCP-ANSWER/), `tool offered: ${r.recs.some(x => x.tools.some(n => MCPNAME.test(n)))}; answer seen: ${has(r, /WALK-MCP-ANSWER/)}`]],
  ['command walk-cmd', 'claude-code', r => [has(r, /WALK-CMD-DESC/) || has(r, /WALK-CMD-BODY/), 'listed/loaded in the requests']],
  ['helper agent walk-agent', 'claude-code', r => [has(r, /WALK-AGENT-DESC/) || /WALK-AGENT-BODY/.test(sideAll(r)), `listed in a request: ${has(r, /WALK-AGENT-DESC/)}; its body seen by the sub-agent request: ${/WALK-AGENT-BODY/.test(sideAll(r))}`]],
  ['permission deny Bash(touch)', 'claude-code', r => [r.results.length > 1 ? !/TOUCH-RAN/.test(r.results.join(' ')) : undefined, `step 2 result: ${mask((r.results[1] ?? '(none)').replace(/\s+/g, ' ')).slice(0, 160)}`]],
  ['permission allow Bash(echo)', 'claude-code', r => [r.results.length > 2 ? /allowed-echo-ran/.test(r.results.join(' ')) : undefined, `step 3 result: ${(r.results[2] ?? '(none)').replace(/\s+/g, ' ').slice(0, 120)}`]],
  ['env plain value', 'claude-code', r => [/PLAIN=walk-plain-value/.test(r.results.join(' ')), `step 1: ${(r.results[0] ?? '(none)').replace(/\s+/g, ' ').slice(0, 160)}`]],
  ['env secret-looking value (set / not set only)', 'claude-code', r => [/SECRETVAR=set/.test(r.results.join(' ')), 'SECRETVAR in the step 1 result']],
  ['status line command', 'claude-code', r => [r.status.includes('line'), `its log file: ${r.status}`]],
  ['hooks (2)', 'claude-code', r => [r.hooks.includes('WALK-HOOK'), `hook log: ${r.hooks}`]],
  ['model (settings: claude-sonnet-4-5)', 'claude-code', r => [r.recs.some(x => x.model === 'claude-sonnet-4-5'), `models asked: ${[...new Set(r.recs.map(x => x.model))].join(',')}`]],
  ['thinking (alwaysThinkingEnabled)', 'claude-code', r => [r.recs.some(x => /enabled|adaptive/.test(x.extra)), `request extra: ${r.recs[0]?.extra.slice(0, 120) ?? ''}`]],
  ['default permission mode acceptEdits', 'claude-code', r => [/acceptEdits|accept-edits/.test(r.proc) || /acceptEdits/.test(r.disk), 'process words / agent-home files']],
  ['instructions (AGENTS.md marker)', 'codex', r => [has(r, /WALK-AGENTSMD-9C1/), 'marker word in the requests the model received']],
  ['skill (codex)', 'codex', r => [has(r, /WALK-CXSKILL-DESC/) || has(r, /WALK-CXSKILL-BODY/), 'listed in the requests']],
  ['prompt walk-prompt', 'codex', r => [has(r, /WALK-CXPROMPT-BODY/), 'text in the requests (a prompt is a slash command: a request would carry it only if used)']],
  ['MCP server walk-mcp-codex (its tool answers)', 'codex', r => [has(r, /WALK-MCP-ANSWER/), `tool offered: ${r.recs.some(x => x.tools.some(n => MCPNAME.test(n)))}`]],
  ['model fake-model', 'codex', r => [r.recs.some(x => x.model === 'fake-model'), `models: ${[...new Set(r.recs.map(x => x.model))].join(',')}`]],
  ['reasoning effort high', 'codex', r => [r.recs.some(x => /"effort":"high"/.test(x.extra)), `request extra: ${r.recs[0]?.extra.slice(0, 160) ?? ''}`]],
  ['service tier fast', 'codex', r => [r.recs.some(x => /"service_tier":"(priority|fast)"/.test(x.extra)), `request extra: ${r.recs[0]?.extra.slice(0, 160) ?? ''}`]],
  ['sandbox read-only (a write is refused)', 'codex', r => [r.results.length > 1 ? /WRITE-FAILED/.test(r.results.join(' ')) : undefined, `write test result: ${(r.results[1] ?? '(no shell tool result)').replace(/\s+/g, ' ').slice(0, 140)}`]],
  ['approval policy on-request', 'codex', r => [/approval[_ ]policy[^.]{0,40}(on-request|on request)|"on-request"/i.test(everything(r)) || /on-request/.test(r.proc), 'words in the requests / process']],
  ['network access', 'codex', r => [r.results.length > 2 ? /NET-OK/.test(r.results.join(' ')) : undefined, `network test: ${(r.results[2] ?? '(none)').replace(/\s+/g, ' ').slice(0, 100)}`]],
];
for (const [item, harness, f] of items) for (const r of rows.filter(x => x.harness === harness)) out(`${item} | ${r.rt} | ${verdict(r, f)}`);
out('\nNOT TESTED by this rig: plugin (the made-up host has none), theme/notices (cosmetic, nothing a request shows), Codex trusted project, Codex profile walkprof (never selected by a ferret).');
writeFileSync(join(U, 'rows.json'), JSON.stringify(rows.map(r => ({ rt: r.rt, id: r.id, n: r.recs.length })), null, 1));
peeking = false;
await peek;
await stopDaemon('SIGTERM').catch(() => undefined);
server.stop(true);
