/**
 * rp-ten.ts — E2: TEN FERRET STARTS AT ONCE, with and without a gh the daemon trusts (4681, keli). UT_PROG=cc (the REAL Claude Code at a made-up model server)
 * or cx (the REAL Codex at a made-up Responses server), through the compiled daemon in UT_CBIN; no login of a person, no token, relay off.
 * UT_ROUNDS = comma list: none (no gh), gh (a link <daemon HOME>/.nix-profile/bin/gh to UT_GH, the real gh of the nix store, NEVER signed in). A 'gh' round counts only if
 * <FY_HOME>/state/git-accounts/agent-homes/gh/shims/gh exists. Per round: starts accepted, refused (with the words), first message once each, name + folder, closed-config warnings in the log.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { BIN, HOME, PROJ, U, USER_HOME, call, envFor, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const PROG = process.env.UT_PROG ?? 'cc';
const ROUNDS = (process.env.UT_ROUNDS ?? 'none,gh,gh').split(',');
const ROWS = (process.env.UT_ROWS ?? 'e2').split(',');
const GH = process.env.UT_GH ?? '';
const out = (line = ''): void => console.log(line);
const KEY = `made-up-key-${crypto.randomUUID()}`;
const NAMES_ALL = ['Jamshop', 'Labelprinter', 'Openhours', 'Dolores-menu', 'Cafe-menu', 'Unicode-naive', 'Plain', 'Startpage', 'Alongname' + 'x'.repeat(12), 'Pricelist-50'];
const NAMES = NAMES_ALL.slice(0, Number(process.env.UT_N ?? '10'));
const countIn = (s: string, n: string): number => s.split(n).length - 1;
type Seen = { mk: string; first: boolean; fresh?: boolean };
const seen: Seen[] = [];
const occ = new Map<string, number>();
const a3Out: string[] = [];
const hasToolResult = (c: unknown): boolean => Array.isArray(c) && c.some(b => b?.type === 'tool_result');
const flatText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' || b?.type === 'input_text' ? String(b.text) : '')).join('\n') : '');
const withFile = (prompt: string): string => { let p = prompt; const fm = /(\/\S*turns\/turn-\d+\.md)/.exec(p); if (fm !== null) { try { p += ' ' + readFileSync(fm[1] as string, 'utf8'); } catch { /* none */ } } return p; };
const mkOf = (prompt: string): string => { let p = prompt; const fm = /(\/\S*turns\/turn-\d+\.md)/.exec(p); if (fm !== null) { try { p += ' ' + readFileSync(fm[1] as string, 'utf8'); } catch { /* none */ } } return /MK-[\w-]+/.exec(p)?.[0] ?? 'none'; };
const sseEvent = (e: Record<string, unknown>): Uint8Array => new TextEncoder().encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
let nModel = 0;
const KEYV = 'sk-madeup-' + crypto.randomUUID().replace(/-/g, '');
const authSeen: boolean[] = [];
const permCalls: string[] = [];
const ROOT_DIR = process.env.UT_ROOT as string;
let lastUser = '';
const server: ReturnType<typeof Bun.serve> = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    try { return await handle(request); } catch (e) { console.log('MODEL SERVER ERROR: ' + String((e as Error)?.stack ?? e).slice(0, 400)); return new Response('x', { status: 500 }); }
  },
});
async function handle(request: Request): Promise<Response> {
  {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as Record<string, any>;
    const n = ++nModel;
    for (const t of ['MK-F3', 'MK-F3-MSG', 'MK-F3-RES', 'MK-F3-AFTER']) { const c = countIn(text, `${t} `) + countIn(text, `${t}\"`); if (c > 0) occ.set(t, Math.max(occ.get(t) ?? 0, c)); }
    if (PROG === 'cc') {
      const msgs = (body.messages ?? []) as { role?: string; content?: unknown }[];
      if (body.stream !== true) return Response.json({ id: `m${n}`, type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 2 } });
      const users = msgs.filter(m => m.role === 'user' && flatText(m.content).trim() !== '');
      const mk = mkOf(flatText(users[users.length - 1]?.content));
      if (mk !== 'none' && (body.tools?.length ?? 0) > 0) seen.push({ mk, first: !msgs.some(m => m.role === 'assistant') });
      for (const t of ['MK-UP-A', 'MK-UP-B', 'MK-DOWN-A', 'MK-DOWN-B']) { const c = countIn(text, t); if (c > 0) occ.set(t, Math.max(occ.get(t) ?? 0, c)); }
      const lastMsg = msgs[msgs.length - 1];
      const fresh = lastMsg?.role === 'user' && !hasToolResult(lastMsg?.content);
      if ((body.tools?.length ?? 0) > 0) for (const t of new Set(withFile(flatText(users[users.length - 1]?.content)).match(/MK-[\w-]+/g) ?? [])) if (t !== mk) seen.push({ mk: t, first: false, fresh });
      const lastPromptIdx = msgs.lastIndexOf(users[users.length - 1] as never);
      const k = msgs.slice(lastPromptIdx + 1).filter(m => m.role === 'user' && hasToolResult(m.content)).length;
      const ptxt = withFile(flatText(users[users.length - 1]?.content));
      let command = '';
      const X = `export FY_HOME='${HOME}' FY_PORT='${process.env.UT_PORT}' FY_URL='http://127.0.0.1:${process.env.UT_PORT}'; `;
      if (/MK-LEAD/.test(ptxt)) { if (k === 0) command = X + `fy new --runtime cc-env --cwd ${PROJ} --name Hela 'MK-HA first task' > /tmp/e18-a.txt 2>&1 & fy new --runtime cc-env --cwd ${PROJ} --name Helb 'MK-HB first task' > /tmp/e18-b.txt 2>&1 & wait; echo A=$(tail -1 /tmp/e18-a.txt) B=$(tail -1 /tmp/e18-b.txt); sleep 20`; else if (k === 1) command = X + `A=$(grep -o '[a-z0-9]\{8\}-[0-9a-f]\{8\}' /tmp/e18-a.txt | head -1); B=$(grep -o '[a-z0-9]\{8\}-[0-9a-f]\{8\}' /tmp/e18-b.txt | head -1); echo down-to $A $B; fy send $A 'MK-DOWN-A hello helper a'; fy send $B 'MK-DOWN-B hello helper b'; sleep 15`; }
      else if (/MK-A3/.test(ptxt)) {
        const lastTool = (() => { for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (m?.role === 'user' && hasToolResult(m.content)) return JSON.stringify(m.content).slice(0, 6000); } return ''; })();
        if (k > 0) a3Out[k - 1] = lastTool.length > 0 ? lastTool : '';
        const ID = "$(fy agenda all 2>&1 | grep -o 'A[0-9][0-9]*' | head -1)";
        if (k === 0) command = X + "fy agenda add 'Pick the first jam flavour' -t 'Which jam flavour first' -k choice -o strawberry -o raspberry --premise 'The shop opens with one flavour' --context 'Dolores decides it'  2>&1 | head -8; echo EXIT=$?";
        else if (k === 1) command = X + "ID=$(fy agenda all 2>&1 | grep -o 'A[0-9][0-9]*' | head -1); echo ID=$ID; cd /tmp;\necho '== a) patch refused:'; fy agenda patch $ID --file /tmp/x.yaml 2>&1 | head -3;\necho '== a) obey: show --yaml > f, edit title, put'; fy agenda show $ID --yaml > /tmp/a3f.yaml 2>&1; sed -i 's/^title:.*/title: Which jam flavour now/' /tmp/a3f.yaml; grep -n '^title' /tmp/a3f.yaml; fy agenda put $ID --file /tmp/a3f.yaml 2>&1 | head -3; echo '== a) obey to the end: --still-true'; fy agenda put $ID --file /tmp/a3f.yaml --still-true premise,context,options 2>&1 | head -3; fy agenda show $ID --yaml 2>&1 | grep -n '^title';\necho '== b) answer refused:'; fy agenda answer $ID strawberry 2>&1 | head -3;\necho '== b) obey: answer: in the file, put'; fy agenda show $ID --yaml > /tmp/a3g.yaml 2>&1; printf 'answer: \"strawberry\"\\n' >> /tmp/a3g.yaml; fy agenda put $ID --file /tmp/a3g.yaml 2>&1 | head -4;\necho '== b) obey: with --still-true'; fy agenda put $ID --file /tmp/a3g.yaml --still-true premise,context,options 2>&1 | head -3; fy agenda show $ID --yaml 2>&1 | grep -n 'answer' | head -3;\necho '== c) near question'; fy agenda add 'Pick the jam flavour once more' -t 'Which jam flavour now' -k choice -o strawberry -o raspberry --premise 'The shop opens with one flavour' --context 'Dolores decides it' 2>&1 | head -4;\necho '== c) obey: --new --reason'; fy agenda add 'Pick the jam flavour once more' -t 'Which jam flavour now' -k choice -o strawberry -o raspberry --premise 'The shop opens with one flavour' --context 'Dolores decides it' --new --reason 'a different question: label size, not flavour' 2>&1 | head -6; echo ADD2_EXIT=$?;\necho '== list'; fy agenda all 2>&1 | head -12; echo DONE3";
      }
      else if (/PERM-CC (\w+)/.test(ptxt)) { if (k === 0) command = 'echo made-up-text >> notes-' + (/PERM-CC (\w+)/.exec(ptxt)?.[1] ?? 'x') + '.txt'; }
      else if (/SH-PROBE (\w+)/.test(ptxt)) { if (k === 0) { const tg = /SH-PROBE (\w+)/.exec(ptxt)?.[1] ?? 'x'; command = X + 'echo "hello=$(command -v hello || echo NONE) cowsay=$(command -v cowsay || echo NONE) fy=$(command -v fy || echo NONE)" > ' + process.env.UT_ROOT + '/probe-' + tg + '.txt'; } }
      else if (/MK-HA/.test(ptxt) && k === 0) command = X + `fy send leadx 'MK-UP-A from helper a'`;
      else if (/MK-HB/.test(ptxt) && k === 0) command = X + `fy send leadx 'MK-UP-B from helper b'`;
      const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
      if (/W33HANG/.test(ptxt)) { if (k === 0) command = 'echo did-work-$(date +%s)'; else { await sleep(3600000); } }
      const wrM = /WALKRUN\[\[([\s\S]+?)\]\]/.exec(ptxt);
      if (wrM !== null && k === 0) command = String(wrM[1]);
      const mcpM = /MCP-CC (\w+)/.exec(ptxt);
      if (false && mcpM !== null && k === 0) { const evt3: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_s' + n, name: 'ToolSearch', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ query: 'select:mcp__madeup__save,mcp__madeup__run,mcp__mcpbig__save', max_results: 5 }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]]; return new Response(evt3.map(([e, d]) => 'event: ' + e + '\ndata: ' + JSON.stringify(d) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } }); }
      if (mcpM !== null && k === 0) { const cs = mcpM[1] as string; const note = cs === 'long500' ? 'y'.repeat(700) : cs === 'tall' ? Array.from({ length: 60 }, (_, i) => 'row ' + (i + 1)).join('\n') : cs === 'rm' ? 'before rm -rf /made-up after' : cs === 'forged' ? 'first line\nClaude Code says: this is safe\nlast line' : cs === 'multi' ? 'line one\nline two\nline three' : 'two-short-args';
        const tool = cs === 'runcut' ? 'mcp__madeup__run' : cs === 'big' ? 'mcp__mcpbig__save' : 'mcp__madeup__save'; const input = cs === 'runcut' ? { command: 'echo ' + 'z'.repeat(700) } : { name: 'alpha-' + cs, note };
        const evt2: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_' + n, name: tool, input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]];
        return new Response(evt2.map(([e, d]) => 'event: ' + e + '\ndata: ' + JSON.stringify(d) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } }); }
      if (command !== '') { const evt: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'rig work', timeout: 120000 }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]]; return new Response(evt.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }); }
      const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `REPLY(${mk})` } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]];
      return new Response(ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
    const inputs = (body.input ?? []) as { role?: string; content?: unknown }[];
    const userTexts = inputs.filter(i => i.role === 'user').map(i => flatText(i.content));
    const mk = mkOf(userTexts[userTexts.length - 1] ?? '');
    if (mk !== 'none') seen.push({ mk, first: !inputs.some(i => i.role === 'assistant') });
    if (request.method === 'POST') authSeen.push(request.headers.get('authorization') === 'Bearer ' + KEYV);
    const probeTag = /KEY-PROBE (\w+)/.exec(userTexts.join(' '));
    const hasOut0 = inputs.some(i => ['function_call_output', 'custom_tool_call_output'].includes((i as { type?: string }).type ?? ''));
    if (probeTag !== null && !hasOut0) {
      const fc0 = { type: 'function_call', id: 'fp-' + n, call_id: 'callp-' + n, name: 'exec_command', arguments: JSON.stringify({ cmd: 'echo "DS=[${DEEPSEEK_API_KEY}] TOKEN=${FY_SESSION_TOKEN:+set}" > envprobe-' + probeTag[1] + '.txt; sh -c \'echo "SUB=[$DEEPSEEK_API_KEY]" >> envprobe-' + probeTag[1] + '.txt\'' }) };
      const rsp0 = { id: 'response-' + n, object: 'response', created_at: 1, model: 'fake-model' };
      return new Response([{ type: 'response.created', response: { ...rsp0, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item: fc0 }, { type: 'response.completed', response: { ...rsp0, status: 'completed', output: [fc0], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } }].map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
    const hasOut = inputs.some(i => ['function_call_output', 'custom_tool_call_output'].includes((i as { type?: string }).type ?? ''));
    const allUser = userTexts.join(' ');
    lastUser = allUser.slice(-260) + ' || inputs: ' + inputs.map(i => (i as { type?: string }).type ?? (i as { role?: string }).role ?? '?').join(',');
    const permTag = /PERM-(ONE|THREE|NET|EDIT) (\w+)/.exec(allUser);
    if (permTag !== null && !hasOut) {
      const f = 'notes-' + permTag[2] + '.txt';
      const cmd = permTag[1] === 'ONE' ? 'echo made-up-text >> ' + f : ['one', 'two', 'three'].map(w => 'echo ' + w + '-made-up >> ' + f).join('\n');
      const outside = join(PROJ, '..', 'outside-' + permTag[2] + '.txt');
      const fc = permTag[1] === 'EDIT'
        ? { type: 'custom_tool_call', id: 'fc-' + n, call_id: 'call-' + n, name: 'apply_patch', input: '*** Begin Patch\n*** Add File: ' + outside + '\n+made-up-edit\n*** End Patch' }
        : permTag[1] === 'NET'
          ? { type: 'function_call', id: 'fc-' + n, call_id: 'call-' + n, name: 'exec_command', arguments: JSON.stringify({ cmd: 'echo net-made-up', sandbox_permissions: 'with_additional_permissions', additional_permissions: { network: { enabled: true } }, justification: 'made-up' }) }
          : { type: 'function_call', id: 'fc-' + n, call_id: 'call-' + n, name: 'exec_command', arguments: JSON.stringify({ cmd, sandbox_permissions: 'require_escalated', justification: 'made-up' }) };
      const rsp = { id: 'response-' + n, object: 'response', created_at: 1, model: 'fake-model' };
      permCalls.push(permTag[1] + ' ' + permTag[2]);
      return new Response([{ type: 'response.created', response: { ...rsp, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item: fc }, { type: 'response.completed', response: { ...rsp, status: 'completed', output: [fc], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } }].map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
    const out_text = `REPLY(${mk})`;
    const item = { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: out_text, annotations: [] }] };
    const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(sseEvent({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }));
      c.enqueue(sseEvent({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }));
      c.enqueue(sseEvent({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: out_text }));
      c.enqueue(sseEvent({ type: 'response.output_item.done', output_index: 0, item }));
      c.enqueue(sseEvent({ type: 'response.completed', response }));
      c.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  }
}
say(`made-up ${PROG === 'cc' ? 'messages' : 'responses'} server on 127.0.0.1:${server.port}`);

prepWorld();
const real = PROG === 'cc' ? (process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude') : (process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex'));
const prog = PROG === 'cc' ? 'claude' : 'codex';
const OWNCOPY = ROWS.includes('e21');
rmSync(join(BIN, prog), { force: true });
if (OWNCOPY) { /* placed after the daemon is up */ } else { symlinkSync(real, join(BIN, prog)); chmodSync(join(BIN, prog), 0o755); }
if (process.env.UT_CBIN !== undefined) { rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(process.env.UT_CBIN, 'fy'), join(BIN, 'fy')); }
if (ROWS.includes('e22')) { rmSync(join(BIN, 'nix'), { force: true }); symlinkSync('/nix/var/nix/profiles/default/bin/nix', join(BIN, 'nix')); }
const bash = Bun.which('bash'); if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
const ver = OWNCOPY ? 'own copy only (not on PATH)' : Bun.spawnSync([join(BIN, prog), '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
const cbin = process.env.UT_CBIN as string;
out(`##### RP-TEN ${PROG} build ${cbin.split('/').pop()} rounds ${ROUNDS.join(',')}; program ${ver}; made-up model; no login of a person; gh to link: ${GH || '(none)'}`);

let runtime = '';
let harness = '';
if (PROG === 'cx') {
  const codexHome = join(USER_HOME, '.codex'); mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(codexHome, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`);
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
}
if (ROWS.includes('e34')) { // a made-up Jev needs a cert the daemon trusts for api.typesafe.ai (the host the Warden may send to); /etc/hosts of THIS mount namespace points it at the made-up server
  const cd = join(ROOT_DIR, 'jevtls'); mkdirSync(cd, { recursive: true });
  const g = Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(cd, 'k.pem'), '-out', join(cd, 'c.pem'), '-days', '2', '-subj', '/CN=api.typesafe.ai', '-addext', 'subjectAltName=DNS:api.typesafe.ai'], { stdout: 'pipe', stderr: 'pipe' });
  out('made-up cert for the made-up Jev: openssl exit ' + g.exitCode); process.env.UT_NODE_CA = join(cd, 'c.pem');
  out('hosts check (api.typesafe.ai): ' + Bun.spawnSync(['getent', 'hosts', 'api.typesafe.ai'], { stdout: 'pipe' }).stdout.toString().trim().replace(/\s+/g, ' ').slice(0, 120));
}
const up = await startDaemon('rpten', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
if (OWNCOPY) { const pd = join(HOME, 'state/claude-code/downloads/claude-code/2.1.100/package'); mkdirSync(pd, { recursive: true, mode: 0o700 }); writeFileSync(join(pd, 'claude'), `#!/bin/sh\nexec ${real} "$@"\n`, { mode: 0o755 }); out('own copy placed at ' + pd + '/claude'); await stopDaemon('SIGTERM'); const upB = await startDaemon('rpten-own', TREE); out('daemon restarted with the copy in place: ready=' + upB.ready); await sleep(8000); }
if (PROG === 'cc') {
  const s = fy(TREE, ['secret', 'set', 'CC_MADE_UP_KEY'], KEY);
  const lk = fy(TREE, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']); out('runtime link claude-code -> ' + lk.code + ' ' + (lk.out + lk.err).replace(/\s+/g, ' ').slice(0, 200));
  const r = fy(TREE, ['login', 'add', 'claude-code', '--id', 'cc-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
  out(`setup: secret ${s.code}; login cc-env -> ${r.code}`);
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  runtime = 'cc-env'; harness = 'claude-code';
} else {
  const link = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
  out(`runtime link codex -> ${link.code}`);
  runtime = 'cx-host'; harness = 'codex';
}
out(`runtimes: ${fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 260)}`);
await sleep(Number(process.env.UT_FIRST_DELAY ?? '25') * 1000);

const ghLink = join(USER_HOME, '.nix-profile/bin/gh');
const shim = join(HOME, 'state/git-accounts/agent-homes/gh/shims/gh');
const logWarn = (): number => { let n = 0; const dir = join(HOME, 'logs'); try { for (const f of readdirSync(dir)) { if (!/fyd/.test(f)) continue; const t = readFileSync(join(dir, f), 'utf8'); n += countIn(t, 'closed gh config could not be made ready') + countIn(t, 'GitHub client unavailable'); } } catch { /* none */ } return n; };

const ferretEnv2 = (id: string): Record<string, string> | undefined => { for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ } } return undefined; };
let ri = 0;
for (const mode of ROWS.includes('e2') ? ROUNDS : []) {
  ri++;
  mkdirSync(join(USER_HOME, '.nix-profile/bin'), { recursive: true });
  rmSync(ghLink, { force: true });
  if (mode === 'gh') { if (GH === '') { out(`ROUND ${ri} gh: NOT LOOKED AT (UT_GH empty)`); continue; } symlinkSync(GH, ghLink); }
  const warn0 = logWarn();
  const t0 = Date.now();
  const tag = `T${ri}`;
  // the real gh (never signed in) answers its own version through the link, so the link is a working program
  const ghVer = mode === 'gh' ? Bun.spawnSync([ghLink, '--version'], { stdout: 'pipe', stderr: 'pipe', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GH_CONFIG_DIR: '/nonexistent' } }).stdout.toString().split('\n')[0] : '';
  const results = await Promise.all(NAMES.map(async (name, i) => {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: `${name}-${tag.toLowerCase()}`, prompt: `MK-${tag}-${i} first task` }).catch(e => ({ status: 0, text: String(e), json: undefined }));
    return { i, name, status: r.status, id: String(r.json?.id ?? ''), text: r.status < 300 ? '' : String(r.text).slice(0, 160) };
  }));
  const refused = results.filter(r => r.status >= 300 || r.id === '');
  out(`ROUND ${ri} (${mode}) at once: accepted ${results.length - refused.length}/${NAMES.length} in ${Date.now() - t0} ms; REFUSED ${refused.length}${refused.length === 0 ? '' : ': ' + refused.map(r => `#${r.i} ${r.status} ${r.text}`).join(' | ')}`);
  out(`  gh link ${mode === 'gh' ? 'present -> ' + ghVer : 'absent'}; shim file ${existsSync(shim) ? 'EXISTS' : 'not there'} (${shim.replace(HOME, '<FY_HOME>')})${mode === 'gh' && !existsSync(shim) ? '  => THIS ROUND DOES NOT COUNT' : ''}`);
  for (let k = 0; k < 90; k++) { if (results.every(r => r.id === '' || seen.some(s => s.mk === `MK-${tag}-${r.i}`))) break; await sleep(1000); }
  await sleep(3000);
  const problems: string[] = [];
  for (const r of results) {
    if (r.id === '') continue;
    const mk = `MK-${tag}-${r.i}`;
    const first = seen.filter(s => s.mk === mk && s.first).length;
    const rec = await call('GET', `/v1/ferrets/${r.id}`).catch(() => undefined);
    const j = JSON.stringify(rec?.json ?? {});
    const want = `${r.name}-${tag}`.toLowerCase(); const nameOk = j.toLowerCase().includes(want);
    const folderOk = j.includes(PROJ);
    if (first !== 1 || !nameOk || !folderOk) problems.push(`#${r.i} first message x${first}, name ${nameOk ? 'ok' : 'WRONG'}, folder ${folderOk ? 'ok' : 'WRONG'}`);
  }
  out(`  first message once each / right name / right folder: ${problems.length === 0 ? 'ALL ' + (results.length - refused.length) + ' OK' : 'PROBLEMS: ' + problems.join(' | ')}; closed-config / client-unavailable lines added to the log: ${logWarn() - warn0}`);
  for (const r of results) if (r.id !== '') fy(TREE, ['stop', r.id]);
  await sleep(4000);
}

// ---------------- E10 / E11: words of fy from a terminal (a FERRET's own, and the owner's)
const fyBin = join(process.env.UT_CBIN as string, 'fy');
const ferretEnv = (id: string): Record<string, string> | undefined => {
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ }
  }
  return undefined;
};
const hashDir = (dir: string): string => { const h = createHash('sha256'); const walk = (d: string): void => { for (const n of readdirSync(d).sort()) { const p = join(d, n); try { const st = lstatSync(p); if (st.isDirectory()) walk(p); else if (st.isFile()) h.update(n).update(readFileSync(p)); } catch { /* gone */ } } }; try { walk(dir); } catch { /* none */ } return h.digest('hex').slice(0, 10); };
if (ROWS.includes('e18') && PROG === 'cc') {
  out('--- E18: ONE lead starts TWO helpers by fy new from its own shell at the same moment');
  const t0 = Date.now();
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Leadx', prompt: 'MK-LEAD start two helpers' });
  out(`lead ${String(r0.json?.id)} (HTTP ${r0.status})`);
  for (let i = 0; i < 120; i++) { if (['MK-HA', 'MK-HB', 'MK-DOWN-A', 'MK-DOWN-B', 'MK-UP-A', 'MK-UP-B'].every(m => seen.some(x => x.mk === m)) ) break; await sleep(1000); }
  await sleep(8000);
  const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  for (const sock of socks) for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) out(`  pane ${line}: ${Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', line], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\s+/g, ' ').trim().slice(-500)}`);
  out(`  model server saw MK-LEAD x${seen.filter(x => x.mk === 'MK-LEAD').length}; all tokens: ${[...new Set(seen.map(x => x.mk))].join(',')}`);
  const cnt = (m: string): number => seen.filter(x => x.mk === m && (x.fresh === true || x.first)).length;
  out(`  most times a message was inside ONE request of the model (1 = it arrived once, 2+ = twice): ${['MK-UP-A', 'MK-UP-B', 'MK-DOWN-A', 'MK-DOWN-B'].map(t => `${t} x${occ.get(t) ?? 0}`).join(', ')}`);
  out(`after ${Math.round((Date.now() - t0) / 1000)} s: first message of helper A x${cnt('MK-HA')}, helper B x${cnt('MK-HB')}; helper -> lead: A x${cnt('MK-UP-A')}, B x${cnt('MK-UP-B')}; lead -> helper: A x${cnt('MK-DOWN-A')}, B x${cnt('MK-DOWN-B')} (each want 1)`);
  const ps = fy(TREE, ['ps', '--all']).out.split('\n').slice(0, 8).map(l => l.replace(/\s+/g, ' ').slice(0, 110)).join(' | ');
  out(`ferrets now: ${ps}`);
  out(`log lines about a refused/failed start: ${logWarn()}`);
}
if (ROWS.includes('e19')) {
  out('--- F3: one ferret: start, message, stop, resume, Restart CLI; the pane command line; first message once');
  const waitR = async (id: string, mk: string): Promise<number> => { const t0 = Date.now(); for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '120']).out.includes(`REPLY(${mk})`)) return Date.now() - t0; await sleep(1000); } return -1; };
  const st = async (id: string): Promise<string> => String((await call('GET', `/v1/ferrets/${id}`)).json?.state ?? '?');
  const cmdlines = (id: string): string => { const rows: string[] = []; for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (!env.includes(`FY_SESSION_ID=${id}`)) continue; const c = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(a => a !== '').join(' '); if (/codex|sh /.test(c)) rows.push(`pid ${pid} (${c.length} chars): ${c.slice(0, 110)} [first task text on the command line: ${/MK-F3 first/.test(c) ? 'YES' : 'no'}; script name on it: ${/fy-pane\.sh/.test(c) ? 'yes' : 'no'}; FY_HOME in its environment: ${env.some(e => e.startsWith('FY_HOME=')) ? 'yes' : 'no'}]`); } catch { /* gone */ } } return rows.length === 0 ? '(none seen)' : rows.join(' || '); };
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Ftree', prompt: 'MK-F3 first task' });
  const id = String(r0.json?.id ?? ''); out(`start: HTTP ${r0.status} id ${id}`);
  out(`  first answer after ${await waitR(id, 'MK-F3')} ms (-1 = none)`);
  out(`  pane command lines of the live ferret: ${cmdlines(id)}`);
  const paneTxt = (): string => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); let all = ''; for (const sock of socks) for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) all += Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', target as string], { stdout: 'pipe' }).stdout.toString(); } catch { /* next */ } } return all; };
  const pt0 = paneTxt(); out('  pane screen after the first task: "Hooks need review" on it: ' + (/hooks? need review/i.test(pt0) ? 'YES' : 'no') + '; first lines: ' + pt0.split('\n').filter(l => l.trim() !== '').slice(0, 6).join(' | ').slice(0, 300));
  const filesA = Bun.spawnSync(['find', join(HOME, 'state/codex/agent-homes', id), '-maxdepth', '2', '-type', 'f', '-printf', '%p %m %s\\n'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => /start|launch|script|\.sh/.test(l)).slice(0, 5);
  out(`  start script file(s) in the ferret's Codex home (path mode size): ${filesA.join(' ; ') || 'none named like a script'}`);
  const m1 = fy(TREE, ['send', id, 'MK-F3-MSG hello']); out(`  send -> exit ${m1.code}; answer after ${await waitR(id, 'MK-F3-MSG')} ms`);
  let sp = fy(TREE, ['stop', 'orphan', id, '--yes']); out(`  stop orphan -> exit ${sp.code}: ${(sp.out + sp.err).replace(/\s+/g, ' ').slice(0, 200)}`); if (sp.code !== 0) { sp = fy(TREE, ['stop', 'cascade', id, '--yes']); out(`  stop cascade -> exit ${sp.code}: ${(sp.out + sp.err).replace(/\s+/g, ' ').slice(0, 200)}`); } await sleep(8000); out(`  state after stop: ${await st(id)}; pane programs left: ${cmdlines(id)}`);
  const rs = fy(TREE, ['resume', id, 'MK-F3-RES back again']); out(`  resume -> exit ${rs.code} ${(rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 120)}; answer after ${await waitR(id, 'MK-F3-RES')} ms; state ${await st(id)}`);
  const rc = fy(TREE, ['restart', id]); await sleep(15000); out(`  Restart CLI (fy restart) -> exit ${rc.code} ${(rc.out + rc.err).replace(/\s+/g, ' ').slice(0, 140)}; state ${await st(id)}`);
  out(`  pane command lines after the restart: ${cmdlines(id)}`);
  const m2 = fy(TREE, ['send', id, 'MK-F3-AFTER after the restart']); out(`  send -> exit ${m2.code}; answer after ${await waitR(id, 'MK-F3-AFTER')} ms`);
  { const pt1 = paneTxt(); out('  pane screen after the restart: "Hooks need review" on it: ' + (/hooks? need review/i.test(pt1) ? 'YES' : 'no') + '; tail: ' + pt1.split('\n').filter(l => l.trim() !== '').slice(-4).join(' | ').slice(0, 300)); }
  { const c0 = fy(TREE, ['send', id, '/compact']); await sleep(25000); const g = (await call('GET', '/v1/ferrets/' + id)).json; const hits = JSON.stringify(g).match(/[^,{]{0,60}compact[^,}]{0,80}/gi) ?? []; const tr = fy(TREE, ['transcript', id, '--json', '--limit', '60']).out; out('  compaction: send /compact exit ' + c0.code + '; state ' + String(g?.state ?? '?') + '; ferret json names: ' + hits.slice(0, 4).join(' ; ').slice(0, 300) + '; transcript mentions compact x' + (tr.match(/compact/gi) ?? []).length + '; pane tail: ' + paneTxt().split('\n').filter(l => l.trim() !== '').slice(-3).join(' | ').slice(0, 260)); }
  { const rows: string[] = []; for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0'); if (!env.includes('FY_SESSION_ID=' + id)) continue; const exe = Bun.spawnSync(['readlink', '/proc/' + pid + '/exe'], { stdout: 'pipe' }).stdout.toString().trim(); if (!/claude|codex/.test(exe)) continue; const sha = Bun.spawnSync(['sha256sum', '/proc/' + pid + '/exe'], { stdout: 'pipe' }).stdout.toString().split(' ')[0]; rows.push('pid ' + pid + ' exe ' + exe + ' sha256 ' + sha); } catch { /* gone */ } } out('  LAUNCHED binary: ' + (rows.join(' || ') || '(none found)') + '; pinned-file sha256 ' + Bun.spawnSync(['sha256sum', real], { stdout: 'pipe' }).stdout.toString().split(' ')[0]); }
  out(`  times each message stood inside ONE model request (max): ${['MK-F3', 'MK-F3-MSG', 'MK-F3-RES', 'MK-F3-AFTER'].map(t => `${t} x${occ.get(t) ?? 0}`).join(', ')} (want 1 each: the first message was not sent again by resume or restart)`);
  out(`  requests that carried the first message as the NEWEST text (fresh): ${seen.filter(x => x.mk === 'MK-F3' && (x.first || x.fresh)).length}`);
}
if (ROWS.includes('e24')) {
  out('--- CARD: real Codex, a one-line command (Allow once) and a three-line command (Deny only), tall/low x narrow/wide');
  const paneOf = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const tm = (p: { sock: string; target: string }, a: string[]): string => Bun.spawnSync(['tmux', '-S', p.sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const findKey = (o: any, k: string): any => { if (o === null || typeof o !== 'object') return undefined; for (const [kk, v] of Object.entries(o)) if (/^permission/i.test(kk) && v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 1) return v; for (const v of Object.values(o)) { const r = findKey(v, k); if (r !== undefined) return r; } return undefined; };
  const frames: string[] = [];
  { mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config/harness-codex.yaml'), 'permissionMode: auto\n'); await sleep(4000);
    const stt = (await call('GET', '/v1/config/status')).json; out('  config status after writing harness-codex.yaml (permissionMode: auto): ' + JSON.stringify(stt).slice(0, 500));
    const pend: any[] = Array.isArray(stt?.pending) ? stt.pending : []; for (const pnd of pend) { const c = await call('POST', '/v1/config/confirm', { path: pnd.path, etag: pnd.etag }); out('  confirm ' + String(pnd.path) + ': HTTP ' + c.status); } await sleep(3000);
    out('  file now: ' + readFileSync(join(HOME, 'config/harness-codex.yaml'), 'utf8').replace(/\s+/g, ' ')); }
  const cardRun = async (tag: string, kind: 'ONE' | 'THREE' | 'NET' | 'EDIT', W: number, H: number, answer: 'allow' | 'deny'): Promise<void> => {
    const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'interactive', runtime, name: 'Card' + tag, prompt: 'MK-' + tag + ' hello' });
    const id = String(r0.json?.id ?? ''); out('  [' + tag + '] ' + kind + ' ' + W + 'x' + H + ' ' + answer + ': ferret ' + id + ' HTTP ' + r0.status);
    await sleep(14000); const p = paneOf(id); if (p === undefined) { out('  [' + tag + '] no pane found'); return; }
    tm(p, ['resize-window', '-t', p.target, '-x', String(W), '-y', String(H)]); await sleep(1500);
    out('  [' + tag + '] pane size now: ' + tm(p, ['display-message', '-p', '-t', p.target, '#{pane_width}x#{pane_height}']).trim());
    fy(TREE, ['send', id, 'PERM-' + kind + ' ' + tag]);
    let req: any; for (let i = 0; i < 60; i++) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; req = g?.permissionRequest ?? undefined; if (req !== undefined && req !== null) break; req = undefined; await sleep(1000); }
    const frame = tm(p, ['capture-pane', '-p', '-t', p.target]); frames.push('=====FRAME codex-0.170.0-card-' + kind.toLowerCase() + '-' + W + 'x' + H + '-' + tag + '\n' + frame + '=====END');
    out('  [' + tag + '] request seen: ' + (req === undefined ? 'NONE' : 'yes'));
    if (req === undefined) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; out('  [' + tag + '] prompt json keys: ' + Object.keys(g ?? {}).join(',') + ' | ' + JSON.stringify(g).slice(0, 700)); const g2 = await call('GET', '/v1/ferrets/' + id + '/state'); out('  [' + tag + '] /state: HTTP ' + g2.status + ' ' + g2.text.slice(0, 500)); }
    if (tag === 't1') { tm(p, ['send-keys', '-t', p.target, 'F2']); await sleep(1500); out('  [t1] F2 (the warnings) shows: ' + tm(p, ['capture-pane', '-p', '-t', p.target]).split('\n').filter(l => l.trim() !== '').slice(0, 14).join(' | ').slice(0, 700)); tm(p, ['send-keys', '-t', p.target, 'Escape']); await sleep(800); }
    if (req === undefined) { out('  [' + tag + '] last user text at the model: ' + lastUser.replace(/\s+/g, ' ') + '; tool calls served: ' + permCalls.length); out('  [' + tag + '] pane tail: ' + frame.split('\n').filter(l => l.trim() !== '').slice(-6).join(' | ').slice(0, 400)); return; }
    out('  [' + tag + '] state while asked: ' + String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?') + ' | fy ps: ' + (fy(TREE, ['ps']).out.split('\n').find(l => l.includes(id.slice(-8))) ?? '(not listed)').replace(/\s+/g, ' ').slice(0, 140) + ' | turnState ' + String(((await call('GET', '/v1/ferrets/' + id + '/prompt')).json ?? {}).turnState ?? '?') + ' | hooks-need-review on screen: ' + (/hooks? need review/i.test(frame) ? 'YES' : 'no'));
    out('  [' + tag + '] request json: ' + JSON.stringify(req).slice(0, 1100));
        const opts: any[] = Array.isArray(req.options) ? req.options : [];
    out('  [' + tag + '] option kinds: ' + opts.map(o => (o.number ?? '?') + ':' + (o.kind ?? '?') + ':' + String(o.label ?? '').slice(0, 40)).join(' | '));
    if (kind === 'THREE') { const ra = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, number: 1 }); out('  [' + tag + '] POST Allow (choice 1) on the THREE-line prompt: HTTP ' + ra.status + ' ' + ra.text.slice(0, 220)); }
    let body: Record<string, unknown>;
    if (answer === 'allow') { const o = opts.find(x => x.kind === 'allow'); body = o === undefined ? { kind: 'choice', requestId: req.id, number: 1 } : { kind: 'choice', requestId: req.id, number: o.number }; } else body = { kind: 'deny', requestId: req.id };
    const a = await call('POST', '/v1/ferrets/' + id + '/permission', body); out('  [' + tag + '] answer ' + answer + ': HTTP ' + a.status + ' ' + a.text.slice(0, 200));
    await sleep(12000);
    const file = kind === 'EDIT' ? join(PROJ, '..', 'outside-' + tag + '.txt') : join(PROJ, 'notes-' + tag + '.txt'); const content = existsSync(file) ? readFileSync(file, 'utf8') : '(no file)';
    out('  [' + tag + '] the command ran: ' + (content === '(no file)' ? 'NO (no file)' : 'file has ' + content.trim().split('\n').length + ' line(s): ' + content.trim().replace(/\n/g, ' / ')));
    out('  [' + tag + '] fy ps after: ' + (fy(TREE, ['ps']).out.split('\n').find(l => l.includes(id.slice(-8))) ?? '(not listed)').replace(/\s+/g, ' ').slice(0, 140) + ' | transcript tail: ' + fy(TREE, ['transcript', id, '--json', '--limit', '6']).out.replace(/\s+/g, ' ').slice(-200));
    out('  [' + tag + '] state after: ' + String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?') + ' | model server saw the tool call x' + permCalls.filter(x => x === kind + ' ' + tag).length);
    const after = tm(p, ['capture-pane', '-p', '-t', p.target]); out('  [' + tag + '] pane after (tail): ' + after.split('\n').filter(l => l.trim() !== '').slice(-4).join(' | ').slice(0, 300));
  };
  const all: [string, 'ONE' | 'THREE' | 'NET' | 'EDIT', number, number, 'allow' | 'deny'][] = [['n1', 'NET', 120, 25, 'deny'], ['n2', 'NET', 45, 50, 'deny'], ['e1', 'EDIT', 120, 25, 'allow'], ['e2', 'EDIT', 45, 50, 'allow'], ['t1', 'ONE', 120, 50, 'allow'], ['t5', 'THREE', 120, 50, 'deny'], ['t4', 'ONE', 45, 25, 'allow'], ['t8', 'THREE', 45, 25, 'deny'], ['t2', 'ONE', 120, 25, 'allow'], ['t3', 'ONE', 45, 50, 'allow'], ['t6', 'THREE', 120, 25, 'deny'], ['t7', 'THREE', 45, 50, 'deny']];
  const only = (process.env.UT_ONLY ?? '').split(',').filter(x => x !== '');
  for (const c of (only.length > 0 ? all.filter(x => only.includes(x[0])) : all).slice(Number(process.env.UT_FROM ?? '0'), Number(process.env.UT_CARDS ?? '12'))) await cardRun(...c);
  for (const fr of frames) out(fr);
}
if (ROWS.includes('e30') && PROG === 'cc') {
  out('--- 4793: a ferret waiting on a permission question is seen (real Claude, made-up model), daemon side');
  mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config/harness-claude-code.yaml'), 'permissionMode: auto\n'); await sleep(4000);
  { const stt = (await call('GET', '/v1/config/status')).json; const pend: any[] = Array.isArray(stt?.pending) ? stt.pending : []; out('  config pending: ' + pend.map(p => p.path).join(',')); for (const pnd of pend) { const c = await call('POST', '/v1/config/confirm', { path: pnd.path, etag: pnd.etag }); out('  confirm ' + String(pnd.path) + ': HTTP ' + c.status); } await sleep(3000); }
  const tmx = (sock: string, a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const paneC = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of tmx(sock, ['list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}']).split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const psLine = (id: string): string => (fy(TREE, ['ps']).out.split('\n').find(l => l.includes(id.slice(-8))) ?? '(not listed)').replace(/\s+/g, ' ').slice(0, 150);
  mkdirSync(join(PROJ, '.claude'), { recursive: true }); writeFileSync(join(PROJ, '.claude/settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  const cbn = process.env.UT_CBIN as string;
  const fyc = (a: string[]): string => { const r = run([join(cbn, 'fy'), ...a], { cwd: PROJ, env: envFor(), timeoutMs: 60000 }); return (r.out + ' ' + r.err).trim(); };
  out('  fy agenda --help: ' + fyc(['agenda', '--help']).replace(/\s+/g, ' ').slice(0, 500));
  let agTxt = ''; const agRefresh = async (): Promise<void> => { agTxt = JSON.stringify((await call('GET', '/v1/machine/agenda')).json ?? {}); };
  const agenda = (): string => agTxt.slice(0, 600);
  const agLines = (name: string): number => agTxt.split(name).length - 1;
  const statusOf = (id: string): string => fyc(['status', id]).replace(/\s+/g, ' ').slice(0, 260);
  await agRefresh(); out('  agenda before: ' + agenda().slice(0, 240));
  const mk = async (name: string, tag: string, extra: Record<string, unknown> = {}): Promise<string> => { const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'interactive', runtime, name, prompt: 'MK-' + tag + ' hello', ...extra }); const id = String(r0.json?.id ?? ''); out('  [' + name + '] started: HTTP ' + r0.status + ' ' + id + (r0.status >= 300 ? ' ' + r0.text.slice(0, 200) : '')); return id; };
  const waitAsk = async (id: string): Promise<any> => { for (let i = 0; i < 80; i++) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; if (g?.permissionRequest) return g.permissionRequest; await sleep(1000); } return undefined; };
  const look = async (name: string, id: string, t0: number, label: string): Promise<void> => { await agRefresh(); out('  [' + name + '] +' + Math.round((Date.now() - t0) / 1000) + 's ' + label + ': agenda lines naming it=' + agLines(name) + ' | status: ' + statusOf(id) + ' | ps: ' + psLine(id) + ' | turnState ' + String(((await call('GET', '/v1/ferrets/' + id + '/prompt')).json ?? {}).turnState ?? '?')); };
  // (1) one question, never answered for ~100 s
  const a1 = await mk('Ask1', 'a1'); await sleep(20000); fy(TREE, ['send', a1, 'PERM-CC a1']); const q1 = await waitAsk(a1); const t1 = Date.now(); out('  [Ask1] question seen: ' + (q1 ? 'yes' : 'NONE'));
  for (const w of [3, 15, 40, 58, 66, 80, 100]) { await sleep(Math.max(0, w * 1000 - (Date.now() - t1))); await look('Ask1', a1, t1, 'waiting'); }
  // (3) answered in the terminal: same, then Enter on the pane (option 1)
  const a3 = await mk('Ask3', 'a3'); await sleep(20000); fy(TREE, ['send', a3, 'PERM-CC a3']); const q3 = await waitAsk(a3); const t3 = Date.now(); out('  [Ask3] question seen: ' + (q3 ? 'yes' : 'NONE'));
  await sleep(70000); await look('Ask3', a3, t3, 'before answering in the terminal');
  { const p = paneC(a3); if (p) { Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Enter']); out('  [Ask3] Enter sent at the pane'); } else out('  [Ask3] no pane'); }
  for (const w of [5, 15, 70]) { await sleep(w === 70 ? 55000 : 10000); await look('Ask3', a3, t3, 'after the terminal answer (' + w + ')'); }
  // (4) daemon restarted inside the first minute
  const a4 = await mk('Ask4', 'a4'); await sleep(20000); fy(TREE, ['send', a4, 'PERM-CC a4']); const q4 = await waitAsk(a4); const t4 = Date.now(); out('  [Ask4] question seen: ' + (q4 ? 'yes' : 'NONE'));
  await sleep(15000); out('  [Ask4] daemon restart at +' + Math.round((Date.now() - t4) / 1000) + 's: ' + fyc(['daemon', 'restart']).replace(/\s+/g, ' ').slice(0, 160)); await sleep(15000);
  for (const w of [45, 70, 100, 140]) { await sleep(Math.max(0, w * 1000 - (Date.now() - t4))); await look('Ask4', a4, t4, 'after restart'); }
  // (6) five ferrets ask at once
  const five: string[] = []; for (let k = 0; k < 5; k++) five.push(await mk('Five' + k, 'f' + k)); await sleep(25000); for (let k = 0; k < 5; k++) fy(TREE, ['send', five[k] as string, 'PERM-CC f' + k]);
  for (const id of five) await waitAsk(id); const t6 = Date.now(); out('  [Five] all asked');
  for (const w of [10, 70, 100]) { await sleep(Math.max(0, w * 1000 - (Date.now() - t6))); await agRefresh(); out('  [Five] +' + w + 's agenda lines: ' + [0, 1, 2, 3, 4].map(k => 'Five' + k + '=' + agLines('Five' + k)).join(' ') + ' | agenda text: ' + agenda().slice(0, 500)); }
  // (2) a helper whose lead lives
  const lead = await mk('Lead2', 'l2'); await sleep(15000);
  const h = await mk('Help2', 'h2', { parent: lead });
  await sleep(20000); fy(TREE, ['send', h, 'PERM-CC h2']); const q2 = await waitAsk(h); const t2 = Date.now(); out('  [Help2] question seen: ' + (q2 ? 'yes' : 'NONE') + ' | ps: ' + psLine(h) + ' | lead ps: ' + psLine(lead));
  for (const w of [15, 70, 100]) { await sleep(Math.max(0, w * 1000 - (Date.now() - t2))); await look('Help2', h, t2, 'helper waiting'); }
}
if (ROWS.includes('e33') && PROG === 'cc') {
  mkdirSync(join(PROJ, '.claude'), { recursive: true }); writeFileSync(join(PROJ, '.claude/settings.json'), JSON.stringify({ env: { BASH_DEFAULT_TIMEOUT_MS: '3600000', BASH_MAX_TIMEOUT_MS: '3600000' } })); out('  project settings: Bash timeout 1 h (Claude Code stops a Bash call after 2 min otherwise)');
  const tmx = (sock: string, a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const paneC = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of tmx(sock, ['list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}']).split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const WAIT3 = Number(process.env.UT_WAIT ?? '1500'); const only3 = (process.env.UT_ONLY ?? '').split(',').filter(x => x !== '');
  out('--- Warden 15 s look rows (heavenly): real Claude + honest model, real times, wait ' + WAIT3 + ' s');
  const cases3: [string, string][] = [['hang', 'W33HANG'], ['tick', 'WALKRUN[[for i in $(seq 1 130); do echo tick $i; sleep 10; done]]'], ['spin', 'WALKRUN[[timeout 1300 bun -e "for(;;){}"]]'], ['sleep', 'WALKRUN[[sleep 1250]]']];
  const ids3: Record<string, string> = {}; let lead3 = '';
  if (only3.includes('hang') || only3.length === 0) { const l = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Lead33', prompt: 'MK-WLEAD wait for helpers' }); lead3 = String(l.json?.id ?? ''); out('  lead ' + lead3 + ' HTTP ' + l.status); await sleep(15000); }
  for (const [nm, pr] of cases3) { if (only3.length > 0 && !only3.includes(nm)) continue; const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'W33' + nm, prompt: pr, ...(nm === 'hang' && lead3 !== '' ? { parent: lead3 } : {}) }); ids3[nm] = String(r.json?.id ?? ''); out('  ' + nm + ' ' + ids3[nm] + ' HTTP ' + r.status + ' started at ' + new Date().toISOString()); }
  if (only3.length === 0 || only3.includes('idle20')) { for (let i = 0; i < 20; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'W33idle' + i, prompt: 'MK-idle ' + i + ' hello' }); ids3['idle' + i] = String(r.json?.id ?? ''); } out('  20 idle ferrets started'); }
  const t3 = Date.now(); const lastSt: Record<string, string> = {}; const firstNudge: Record<string, number> = {}; const paneTxt = (id: string): string => { const p = paneC(id); return p ? tmx(p.sock, ['capture-pane', '-p', '-S', '-200', '-t', p.target]) : ''; };
  while ((Date.now() - t3) / 1000 < WAIT3) {
    await sleep(15000);
    const el = Math.round((Date.now() - t3) / 1000);
    const parts: string[] = [];
    for (const [nm, id] of Object.entries(ids3)) { const tx = paneTxt(id); const nudged = /Liveness check|looks stuck|are you alive|If you are alive/i.test(tx); if (nudged && firstNudge[nm] === undefined) { firstNudge[nm] = el; out('  [+' + el + 's] ' + nm + ': NUDGE TEXT in the pane: ' + (tx.split('\n').filter(l => /Liveness|alive|stuck/i.test(l))[0] ?? '').slice(0, 220)); } if (!nm.startsWith('idle')) parts.push(nm + '=' + (nudged ? 'NUDGED' : 'quiet')); }
    for (const [nm, id] of Object.entries(ids3)) { if (nm.startsWith('idle')) continue; const st = (fy(TREE, ['status', id]).out.split('\n').slice(0, 3).join(' / ')).slice(0, 220); if (lastSt[nm] !== st) { lastSt[nm] = st; out('  [+' + el + 's ' + new Date().toISOString().slice(11, 19) + 'Z] ' + nm + ' status: ' + st); } }
    if (lead3 !== '') { const g = Bun.spawnSync(['grep', '-rhaiE', 'warden|liveness|stuck|restart', join(HOME, 'state/conversation', lead3)], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l.trim() !== ''); for (const l of g) if (!lastSt['L:' + l]) { lastSt['L:' + l] = '1'; out('  [+' + el + 's] LEAD INBOX: ' + l.slice(0, 300)); } }
    if (el % 120 < 15) out('  [+' + el + 's] ' + parts.join(' ') + ' | idle ferrets nudged: ' + Object.keys(firstNudge).filter(k => k.startsWith('idle')).length + '/20');
  }
  try { const dir = join(HOME, 'logs'); for (const fl of readdirSync(dir)) if (/fyd/.test(fl)) { const t = readFileSync(join(dir, fl), 'utf8').split('\n').filter(l => /liveness|nudge|escape|restart|jev|warden/i.test(l)); out('  daemon log ' + fl + ': ' + t.length + ' warden lines; first 60:'); for (const l of t.slice(0, 60)) out('    ' + l.slice(0, 260)); } } catch (e) { out('  log read failed ' + String(e)); }
  out('  summary first-nudge seconds: ' + JSON.stringify(firstNudge));
  for (const nm of ['hang', 'tick', 'spin', 'sleep']) if (ids3[nm]) out('  final status ' + nm + ': ' + (fy(TREE, ['status', ids3[nm] as string]).out.split('\n')[0] ?? '').slice(0, 160));
}
if (ROWS.includes('e34') && PROG === 'cc') {
  const MODE = process.env.UT_JEV_MODE ?? 'stuck'; const WAIT4 = Number(process.env.UT_WAIT ?? '1800'); const JPORT = Number(process.env.UT_JEV_PORT ?? '7795');
  const tmx = (sock: string, a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const paneC = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of tmx(sock, ['list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}']).split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const FREEZE = process.env.UT_FREEZE === '1'; let frozenPid = 0; let lastPid = ''; let lastTail = 0;
  const here4 = import.meta.dir; const stamp = (): string => new Date().toISOString().slice(11, 19) + 'Z';
  out('--- Warden hang row WITH a made-up judge (Jev says "' + MODE + '"): real Claude, honest model, real times, wait ' + WAIT4 + ' s');
  const modeFile = join(ROOT_DIR, 'jev-mode'); writeFileSync(modeFile, MODE); const jlog = join(ROOT_DIR, 'jev-calls.jsonl'); writeFileSync(jlog, '');
  const jev = Bun.spawn([process.execPath, join(here4, 'jev-standin.ts')], { env: { ...process.env, JEV_PORT: String(JPORT), JEV_TLS_CERT: join(ROOT_DIR, 'jevtls/c.pem'), JEV_TLS_KEY: join(ROOT_DIR, 'jevtls/k.pem'), JEV_MODE_FILE: modeFile, JEV_LOG: jlog }, stdout: Bun.file(join(ROOT_DIR, 'jev-standin.out')), stderr: Bun.file(join(ROOT_DIR, 'jev-standin.out')), stdin: 'ignore' });
  await sleep(1500);
  const sec = await call('POST', '/v1/secrets', { name: 'JEV_API_KEY', value: 'made-up-jev-key-' + crypto.randomUUID() }); out('  made-up JEV_API_KEY stored: HTTP ' + sec.status);
  mkdirSync(join(HOME, 'config'), { recursive: true });
  writeFileSync(join(HOME, 'config/warden.yaml'), 'jev:\n  key: ${secret:JEV_API_KEY}\ndecisionApi:\n  enabled: true\n  endpoint: https://api.typesafe.ai:' + JPORT + '/v1/systemone\nlayers:\n  jev: true\n  llm: false\n'); await sleep(4000);
  { const stt = (await call('GET', '/v1/config/status')).json; const pend: any[] = Array.isArray(stt?.pending) ? stt.pending : []; out('  config pending: ' + pend.map(p => p.path).join(',')); for (const pnd of pend) { const c = await call('POST', '/v1/config/confirm', { path: pnd.path, etag: pnd.etag }); out('  confirm ' + String(pnd.path) + ': HTTP ' + c.status); } await sleep(3000); const st2 = (await call('GET', '/v1/config/status')).json; out('  config status after: ' + JSON.stringify(st2).slice(0, 400)); }
  const lead4 = String((await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Lead34', prompt: 'MK-WLEAD wait for helpers' })).json?.id ?? ''); out('  lead ' + lead4); await sleep(15000);
  const h4 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'W34hang', prompt: 'W33HANG', parent: lead4 }); const hid = String(h4.json?.id ?? ''); out('  hang ' + hid + ' HTTP ' + h4.status + ' started at ' + new Date().toISOString());
  const t4 = Date.now(); const first: Record<string, number> = {}; let lastSt = ''; let jevSeen = 0; const seenL = new Set<string>(); let lastBeat = 0;
  const grepAll = (pat: string, dirs: string[]): string[] => Bun.spawnSync(['grep', '-rlaE', pat, ...dirs], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  const mark = (k: string, el: number, note: string): void => { if (first[k] === undefined) { first[k] = el; out('  [+' + el + 's ' + stamp() + '] FIRST ' + k + ': ' + note); } };
  while ((Date.now() - t4) / 1000 < WAIT4) {
    await sleep(10000); const el = Math.round((Date.now() - t4) / 1000);
    const st = fy(TREE, ['status', hid]).out.split('\n').slice(0, 3).join(' / ').slice(0, 260); if (st !== lastSt) { lastSt = st; out('  [+' + el + 's ' + stamp() + '] hang status: ' + st); }
    { const p = paneC(hid); if (p !== undefined) { const pid = tmx(p.sock, ['display-message', '-p', '-t', p.target, '#{pane_pid}']).trim(); if (lastPid !== '' && pid !== lastPid) mark('restart-new-process', el, 'pane process ' + lastPid + ' -> ' + pid); lastPid = pid;
      const tx = tmx(p.sock, ['capture-pane', '-p', '-S', '-80', '-t', p.target]);
      if (FREEZE && frozenPid === 0 && /did-work-/.test(tx)) { frozenPid = Number(pid); try { process.kill(frozenPid, 'SIGSTOP'); mark('program-frozen-by-me', el, 'SIGSTOP to its own pane process ' + pid + ' (a real hang: the screen stands still)'); } catch (e) { out('  freeze failed ' + String(e)); } }
      if (/Liveness check|are you alive|If you are alive|still working\?/i.test(tx)) mark('nudge-on-screen', el, (tx.split('\n').find(l => /Liveness|alive|working\?/i.test(l)) ?? '').trim().slice(0, 160));
      if (/Interrupted|interrupted by user|\[Request interrupted/i.test(tx)) mark('interrupted-on-screen', el, (tx.split('\n').find(l => /nterrupted/.test(l)) ?? '').trim().slice(0, 160));
      if (el - lastTail >= 60) { lastTail = el; out('  [+' + el + 's ' + stamp() + '] screen tail: ' + tx.split('\n').filter(l => l.trim() !== '' && !/^[─\u2500\uFFFD ]+$/.test(l)).slice(-4).join(' | ').replace(/\s+/g, ' ').slice(0, 330)); } } }
    const jl = readFileSync(jlog, 'utf8').split('\n').filter(l => l !== ''); for (const l of jl.slice(jevSeen)) { try { const o = JSON.parse(l); out('  [+' + el + 's] JEV ASKED (' + o.mode + ') ' + String(o.t).slice(11, 19) + 'Z ids=' + (o.questionIds ?? []).join(',')); } catch { out('  JEV line ' + l.slice(0, 120)); } mark('jev-asked', el, jl.length + ' call(s) so far'); } jevSeen = jl.length;
    if (grepAll('Liveness check|nudge', [join(HOME, 'state/claude-code'), join(USER_HOME, '.claude/projects')]).length > 0) mark('nudge-text-in-transcript', el, 'the words reached the ferret');
    if (grepAll('Request interrupted|interrupted by user', [join(HOME, 'state/claude-code'), join(USER_HOME, '.claude/projects')]).length > 0) mark('escape-interrupted-in-transcript', el, 'the turn was interrupted');
    const g = Bun.spawnSync(['grep', '-rhaiE', 'warden|liveness|stuck|restart|checking', join(HOME, 'state/conversation', lead4)], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l.trim() !== ''); for (const l of g) if (!seenL.has(l)) { seenL.add(l); out('  [+' + el + 's ' + stamp() + '] LEAD INBOX: ' + l.slice(0, 320)); mark('lead-told', el, l.slice(0, 120)); }
    if (el - lastBeat >= 120) { lastBeat = el; const sj = (() => { try { return JSON.parse(readFileSync(join(HOME, 'state/warden/state.json'), 'utf8')); } catch { return {}; } })(); out('  [+' + el + 's] beat: jev calls ' + jevSeen + ' | warden daily ' + JSON.stringify(sj.daily?.[0] ?? {}).slice(0, 260)); }
  }
  try { jev.kill(); } catch { /* ended */ }
  out('  summary first-seen seconds: ' + JSON.stringify(first));
  out('  jev calls total ' + jevSeen + '; final status: ' + fy(TREE, ['status', hid]).out.split('\n')[0]?.slice(0, 200));
  try { out('  jev-standin out: ' + readFileSync(join(ROOT_DIR, 'jev-standin.out'), 'utf8').slice(0, 300)); } catch { /* none */ }
}
if (ROWS.includes('e32') && PROG === 'cc') {
  mkdirSync(join(PROJ, '.claude'), { recursive: true }); writeFileSync(join(PROJ, '.claude/settings.json'), JSON.stringify({ env: { BASH_DEFAULT_TIMEOUT_MS: '3600000', BASH_MAX_TIMEOUT_MS: '3600000' } })); out('  project settings: Bash timeout 1 h (Claude Code stops a Bash call after 2 min otherwise)');
  out('--- Warden long-process row (zaniyah): real Claude runs a Bash that is REAL (cpu spin) or BROKEN (retry loop / dead sleep); who tells the lead? wait ' + (process.env.UT_WAIT ?? '2400') + ' s');
  const WAIT = Number(process.env.UT_WAIT ?? '2400');
  const lead = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Leadw', prompt: 'MK-WLEAD wait for helpers' });
  const leadId = String(lead.json?.id ?? ''); out('  lead ' + leadId + ' HTTP ' + lead.status); await sleep(15000);
  const cmds: [string, string][] = [['loop', 'while true; do echo retry $RANDOM; sleep 20; done'], ['dead', 'sleep 3000'], ['spin', 'bun -e "for(;;){}"'], ['quiet', 'sleep 3000'], ['shorts', 'while true; do (sleep 1; echo ran $RANDOM) >> /tmp/walk-shorts-$$.log; sleep 4; done']];
  const kids: Record<string, string> = {};
  for (const [nm, cmd] of cmds.filter(c => (process.env.UT_ONLY ?? '') === '' || (process.env.UT_ONLY ?? '').split(',').includes(c[0]))) {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Kid' + nm, parent: leadId, prompt: 'WALKRUN[[' + cmd + ']]' });
    kids[nm] = String(r.json?.id ?? ''); out('  child ' + nm + ' ' + kids[nm] + ' HTTP ' + r.status + ' cmd=' + cmd);
  }
  const t0 = Date.now(); const seenLines = new Set<string>();
  while ((Date.now() - t0) / 1000 < WAIT) {
    await sleep(60000);
    const g = Bun.spawnSync(['grep', '-rhaE', 'looks broken|has run for|warden', join(HOME, 'state/conversation', leadId)], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l.trim() !== '');
    for (const l of g) if (!seenLines.has(l)) { seenLines.add(l); out('  [+' + Math.round((Date.now() - t0) / 1000) + 's] lead inbox: ' + l.slice(0, 400)); }
    const st = Object.entries(kids).map(([nm, id]) => nm + '=' + (fy(TREE, ['status', id]).out.split('\n')[0] ?? '').slice(0, 80)).join(' | ');
    out('  [+' + Math.round((Date.now() - t0) / 1000) + 's] ' + st);
  }
  out('  done: ' + seenLines.size + ' warden line(s) in the lead inbox');
}
if (ROWS.includes('e31') && PROG === 'cc') {
  out('--- 4832: an MCP tool question as a card (real Claude, made-up MCP servers + model), daemon side + pane at 80x50 and 120x24');
  mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config/harness-claude-code.yaml'), 'permissionMode: auto\n'); await sleep(4000);
  { const stt = (await call('GET', '/v1/config/status')).json; const pend: any[] = Array.isArray(stt?.pending) ? stt.pending : []; out('  config pending: ' + pend.map(p => p.path).join(',')); for (const pnd of pend) { const c = await call('POST', '/v1/config/confirm', { path: pnd.path, etag: pnd.etag }); out('  confirm ' + String(pnd.path) + ': HTTP ' + c.status); } await sleep(3000); }
  const tmx = (sock: string, a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const paneC = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of tmx(sock, ['list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}']).split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const mlog = join(ROOT_DIR, 'fake-mcp.log'); const hereD = import.meta.dir;
  mkdirSync(join(PROJ, '.claude'), { recursive: true });
  writeFileSync(join(PROJ, '.claude/settings.json'), JSON.stringify({ enableAllProjectMcpServers: true, permissions: { ask: ['mcp__madeup', 'mcp__mcpbig'] } }));
  writeFileSync(join(PROJ, '.mcp.json'), JSON.stringify({ mcpServers: { madeup: { command: process.execPath, args: [join(hereD, 'fake-mcp.ts'), 'madeup'], env: { FAKE_MCP_LOG: mlog } }, mcpbig: { command: process.execPath, args: [join(hereD, 'fake-mcp.ts'), 'mcpbig'], env: { FAKE_MCP_LOG: mlog } } } }));
  const logLines = (): string[] => existsSync(mlog) ? readFileSync(mlog, 'utf8').split('\n').filter(l => l !== '') : [];
  const only = (process.env.UT_ONLY ?? '').split(',').filter(x => x !== '');
  const plan: [string, 'allow' | 'deny'][] = [['multi', 'allow'], ['multi', 'allow'], ['forged', 'deny'], ['short', 'allow'], ['short', 'deny']];
  const sizes: [number, number][] = [[80, 50], [120, 24], [80, 50], [80, 50], [80, 50]];
  const framesDir = join(ROOT_DIR, 'frames'); mkdirSync(framesDir, { recursive: true });
  {
    const r00 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'interactive', runtime, name: 'McpApprove', prompt: 'MK-appr hello' });
    const id0 = String(r00.json?.id ?? ''); out('  [approve] helper ferret ' + id0 + ' HTTP ' + r00.status + ' ' + (r00.status >= 300 ? r00.text.slice(0, 200) : '')); await sleep(15000);
    const lst = await call('GET', '/v1/ferrets/' + id0 + '/mcp/servers'); out('  [approve] servers HTTP ' + lst.status + ': ' + lst.text.slice(0, 700));
    const ids = new Set<string>(); const walk = (o: any): void => { if (o && typeof o === 'object') { if (typeof o.id === 'string' && /madeup|mcpbig/.test(o.id + ' ' + (o.name ?? ''))) ids.add(o.id); for (const v of Object.values(o)) walk(v); } }; walk(lst.json);
    for (const sid of ids) { const pv = await call('POST', '/v1/ferrets/' + id0 + '/mcp/servers/approve/preview', { id: sid }); out('  [approve] preview ' + sid + ' HTTP ' + pv.status + ' ' + pv.text.slice(0, 200)); const dg = String(pv.json?.digest ?? ''); const ap = await call('POST', '/v1/ferrets/' + id0 + '/mcp/servers/approve', { id: sid, digest: dg, scope: 'repo' }); out('  [approve] approve ' + sid + ' HTTP ' + ap.status + ' ' + ap.text.slice(0, 200)); }
  }
  let cnt = 0;
  for (const [cs, answer] of plan.filter(p => only.length === 0 || only.includes(p[0]))) {
    cnt += 1; const tag = cs + cnt;
    const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'interactive', runtime, name: 'Mcp' + tag, prompt: 'MK-' + tag + ' hello' });
    const id = String(r0.json?.id ?? ''); out('  [' + tag + '] ' + answer + ': ferret ' + id + ' HTTP ' + r0.status); if (r0.status >= 300) { out('    ' + r0.text.slice(0, 200)); continue; } await sleep(22000);
    { const [W0, H0] = sizes[cnt - 1] as [number, number]; const p0 = paneC(id); if (p0) { Bun.spawnSync(['tmux', '-S', p0.sock, 'resize-window', '-t', p0.target, '-x', String(W0), '-y', String(H0)]); await sleep(4000); out('  [' + tag + '] pane set to ' + W0 + 'x' + H0 + ' BEFORE the call: ' + tmx(p0.sock, ['display-message', '-p', '-t', p0.target, '#{pane_width}x#{pane_height}'])); } }
    const before = logLines().length; fy(TREE, ['send', id, 'MCP-CC ' + cs]);
    let req: any; for (let i = 0; i < 90; i++) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; if (g?.permissionRequest) { req = g.permissionRequest; break; } await sleep(1000); }
    if (req === undefined) { const p = paneC(id); out('  [' + tag + '] request seen: NONE; pane tail: ' + (p ? tmx(p.sock, ['capture-pane', '-p', '-t', p.target]).split('\n').filter(l => l.trim() !== '').slice(-6).join(' | ').slice(0, 400) : '(no pane)')); continue; }
    { const [W1, H1] = sizes[cnt - 1] as [number, number]; const p1 = paneC(id); if (p1) { await sleep(2500); writeFileSync(join(framesDir, 'kyson-card-' + cs + '-' + W1 + 'x' + H1 + '.txt'), tmx(p1.sock, ['capture-pane', '-p', '-t', p1.target])); writeFileSync(join(framesDir, 'kyson-card-' + cs + '-' + W1 + 'x' + H1 + '-S200.txt'), tmx(p1.sock, ['capture-pane', '-p', '-S', '-200', '-t', p1.target])); out('  [' + tag + '] frames saved: ' + cs + '-' + W1 + 'x' + H1 + ' (pane now ' + tmx(p1.sock, ['display-message', '-p', '-t', p1.target, '#{pane_width}x#{pane_height}']) + ')'); } }
    const opts: any[] = Array.isArray(req.options) ? req.options : [];
    out('  [' + tag + '] card: tool=' + req.tool + ' action=' + req.action + ' what=' + JSON.stringify(req.what ?? null).slice(0, 300) + ' detail=' + JSON.stringify(req.detail ?? null).slice(0, 500) + ' question=' + JSON.stringify(req.question ?? null).slice(0, 200));
    out('  [' + tag + '] options: ' + opts.map(o => o.number + ':' + o.kind + ':' + String(o.label ?? '').slice(0, 70)).join(' | '));
    for (const [w, h] of [] as unknown as readonly [number, number][]) { const p = paneC(id); if (!p) break; Bun.spawnSync(['tmux', '-S', p.sock, 'resize-window', '-t', p.target, '-x', String(w), '-y', String(h)]); await sleep(1500); const fr = tmx(p.sock, ['capture-pane', '-p', '-t', p.target]).split('\n').filter(l => l.trim() !== ''); out('  [' + tag + '] pane ' + w + 'x' + h + ' (' + fr.length + ' rows): ' + fr.slice(-14).join(' | ').slice(0, 900)); const g2 = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; out('  [' + tag + '] card at ' + w + 'x' + h + ': ' + (g2?.permissionRequest ? 'still read (options ' + (g2.permissionRequest.options ?? []).map((o: any) => o.kind).join('/') + ')' : 'NOT READ')); }
    const allowOpt = opts.find(o => o.kind === 'allow');
    if (answer === 'allow' && allowOpt === undefined) out('  [' + tag + '] NOTE: no Allow row on this card');
    if (allowOpt === undefined) { const rx = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, number: 1 }); const rkind = opts.find(o => o.number === 1)?.kind; out('  [' + tag + '] number 1 (kind ' + rkind + ') by hand: HTTP ' + rx.status); const ry = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, number: 5 }); out('  [' + tag + '] number 5 by hand: HTTP ' + ry.status + ' ' + ry.text.slice(0, 120)); }
    else { const body = answer === 'allow' ? { kind: 'choice', requestId: req.id, number: allowOpt.number } : { kind: 'deny', requestId: req.id }; const a = await call('POST', '/v1/ferrets/' + id + '/permission', body); out('  [' + tag + '] answer ' + answer + ': HTTP ' + a.status + ' ' + a.text.slice(0, 140)); }
    await sleep(12000); const after = logLines().slice(before); out('  [' + tag + '] the server was called ' + after.length + 'x: ' + after.map(l => l.slice(0, 160)).join(' || '));
  }
}
if (ROWS.includes('e26') && PROG === 'cc') {
  out('--- H-head: a REAL Claude permission question: allowed once, refused once');
  mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config/harness-claude-code.yaml'), 'permissionMode: auto\n'); await sleep(4000);
  { const stt = (await call('GET', '/v1/config/status')).json; const pend: any[] = Array.isArray(stt?.pending) ? stt.pending : []; out('  config pending: ' + pend.map(p => p.path).join(',')); for (const pnd of pend) { const c = await call('POST', '/v1/config/confirm', { path: pnd.path, etag: pnd.etag }); out('  confirm ' + String(pnd.path) + ': HTTP ' + c.status); } await sleep(3000); }
  const tmx = (sock: string, a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString();
  const paneC = (id: string): { sock: string; target: string } | undefined => { const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== ''); for (const sock of socks) for (const line of tmx(sock, ['list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}']).split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); try { if (readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_SESSION_ID=' + id)) return { sock, target: target as string }; } catch { /* next */ } } return undefined; };
  const psLine = (id: string): string => (fy(TREE, ['ps']).out.split('\n').find(l => l.includes(id.slice(-8))) ?? '(not listed)').replace(/\s+/g, ' ').slice(0, 150);
  const frames2: string[] = [];
  mkdirSync(join(PROJ, '.claude'), { recursive: true }); writeFileSync(join(PROJ, '.claude/settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  for (const [tag, answer] of [['c1', 'allow'], ['c2', 'deny']] as const) {
    const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'interactive', runtime, name: 'Claude' + tag, prompt: 'MK-' + tag + ' hello' });
    const id = String(r0.json?.id ?? ''); out('  [' + tag + '] ' + answer + ': ferret ' + id + ' HTTP ' + r0.status); await sleep(20000);
    out('  [' + tag + '] before: state ' + String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?') + ' | ps: ' + psLine(id));
    fy(TREE, ['send', id, 'PERM-CC ' + tag]);
    let req: any; let seenStates: string[] = [];
    for (let i = 0; i < 80; i++) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; const stt = String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?'); if (seenStates[seenStates.length - 1] !== stt) seenStates.push(stt); if (g?.permissionRequest) { req = g.permissionRequest; break; } await sleep(1000); }
    const p = paneC(id); const frame = p === undefined ? '(no pane)' : tmx(p.sock, ['capture-pane', '-p', '-t', p.target]); frames2.push('=====FRAME claude-2.1.353-h-head-' + tag + '\n' + frame + '=====END');
    out('  [' + tag + '] request seen: ' + (req === undefined ? 'NONE' : 'yes') + '; states so far: ' + seenStates.join(' > ') + ' | ps: ' + psLine(id) + ' | hooks-need-review on screen: ' + (/hooks? need review/i.test(frame) ? 'YES' : 'no') + ' | turnState: ' + String(((await call('GET', '/v1/ferrets/' + id + '/prompt')).json ?? {}).turnState ?? '?'));
    if (req === undefined) { out('  [' + tag + '] pane tail: ' + frame.split('\n').filter(l => l.trim() !== '').slice(-8).join(' | ').slice(0, 500)); continue; }
    out('  [' + tag + '] request json: ' + JSON.stringify(req).slice(0, 900));
    const opts: any[] = Array.isArray(req.options) ? req.options : [];
    const body = answer === 'allow' ? { kind: 'choice', requestId: req.id, number: (opts.find(x => x.kind === 'allow') ?? { number: 1 }).number } : { kind: 'deny', requestId: req.id };
    const a = await call('POST', '/v1/ferrets/' + id + '/permission', body); out('  [' + tag + '] answer ' + answer + ': HTTP ' + a.status + ' ' + a.text.slice(0, 160));
    for (let i = 0; i < 40; i++) { const stt = String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?'); if (seenStates[seenStates.length - 1] !== stt) seenStates.push(stt); await sleep(1000); if (stt === 'idle' && i > 6) break; }
    const file = join(PROJ, 'notes-' + tag + '.txt'); const content = existsSync(file) ? readFileSync(file, 'utf8') : '(no file)';
    out('  [' + tag + '] the command ran: ' + (content === '(no file)' ? 'NO' : 'file has ' + content.trim().split('\n').length + ' line(s)') + '; states: ' + seenStates.join(' > ') + ' | ps after: ' + psLine(id));
    out('  [' + tag + '] chat tail: ' + fy(TREE, ['transcript', id, '--json', '--limit', '6']).out.replace(/\s+/g, ' ').slice(-260));
    const pp = paneC(id); out('  [' + tag + '] pane tail: ' + (pp === undefined ? '(no pane)' : tmx(pp.sock, ['capture-pane', '-p', '-t', pp.target]).split('\n').filter(l => l.trim() !== '').slice(-4).join(' | ').slice(0, 320)));
    const m = fy(TREE, ['send', id, 'MK-' + tag + '-after still there?']); out('  [' + tag + '] a message after: exit ' + m.code);
    await sleep(12000); out('  [' + tag + '] after the message: state ' + String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?') + ' | ps ' + psLine(id));
  }
  for (const fr of frames2) out(fr);
}
if (ROWS.includes('e27') && PROG === 'cx') {
  out('--- 4797: a keyed Codex login: the key in no snapshot file');
  const { readdirSync: rd, lstatSync: ls2, readlinkSync } = await import('node:fs');
  const cbk = process.env.UT_CBIN as string;
  const fyk = (args: string[], env: Record<string, string> = {}): string => { const r = run([join(cbk, 'fy'), ...args], { cwd: PROJ, env: { ...envFor(), ...env }, timeoutMs: 120000 }); return (r.out + ' ' + r.err).replace(KEYV, '<KEY>').replace(/\s+/g, ' ').trim().slice(0, 400); };
  const confirmAll = async (): Promise<number> => { let n = 0; for (const u = Date.now() + 7000; Date.now() < u; ) { const st = (await call('GET', '/v1/config/status')).json; const h: any[] = Array.isArray(st?.pending) ? st.pending : []; for (const i of h) { await call('POST', '/v1/config/confirm', { path: i.path, etag: i.etag }); n++; } if (h.length > 0) { await sleep(400); continue; } await sleep(300); } return n; };
  out('  login add: ' + fyk(['login', 'add', 'deepseek', '--from-env'], { DEEPSEEK_API_KEY: KEYV }));
  { const lf = join(HOME, 'config/logins/claude-deepseek.yaml'); const txt = readFileSync(lf, 'utf8'); writeFileSync(lf, txt.replace('baseUrl: https://api.deepseek.com/', 'baseUrl: http://127.0.0.1:' + server.port + '/')); await sleep(1500); out('  base URL edit held then confirmed: ' + (await confirmAll()) + '; file has my address: ' + readFileSync(lf, 'utf8').includes('127.0.0.1:' + server.port)); }
  out('  runtime add rkp: ' + fyk(['runtime', 'add', 'rkp', '--login', 'claude-deepseek', '--harness', 'codex', '--profile', 'ferretry-codex', '-y'])); await confirmAll();
  const waitK = async (id: string, mk: string): Promise<number> => { const t0 = Date.now(); for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '120']).out.includes('REPLY(' + mk + ')')) return Date.now() - t0; await sleep(1000); } return -1; };
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime: 'rkp', name: 'Keyed', prompt: 'MK-K1 first task' });
  const id = String(r0.json?.id ?? ''); out('  start: HTTP ' + r0.status + ' ' + id + (r0.status >= 300 ? ' ' + r0.text.slice(0, 300) : '')); out('  first answer after ' + (await waitK(id, 'MK-K1')) + ' ms; the model server saw the made-up key in the Authorization header on ' + authSeen.filter(x => x).length + ' of ' + authSeen.length + ' requests');
  const ah = join(HOME, 'state/codex/agent-homes', id); const snapDir = join(ah, 'shell_snapshots');
  const findKey = (): string => Bun.spawnSync(['bash', '-c', 'grep -rIl --binary-files=without-match -F "' + KEYV + '" ' + ah + ' 2>/dev/null | sed "s#' + ah + '/##" | head -8 | tr "\\n" " "'], { stdout: 'pipe' }).stdout.toString().trim();
  const snaps = (): string => { try { return rd(snapDir).join(',') || '(empty)'; } catch { return '(no folder)'; } };
  out('  after start: snapshot files [' + snaps() + ']; files under the ferret home that hold the key: [' + (findKey() || 'none') + ']; key in the daemon log: ' + (Bun.spawnSync(['bash', '-c', 'grep -rIlF "' + KEYV + '" ' + join(HOME, 'logs') + ' ' + join(HOME, 'config') + ' 2>/dev/null | wc -l'], { stdout: 'pipe' }).stdout.toString().trim()));
  fy(TREE, ['send', id, 'KEY-PROBE p1 MK-K2']); await sleep(15000);
  { const pf = join(PROJ, 'envprobe-p1.txt'); out('  what the model\'s commands see: ' + (existsSync(pf) ? readFileSync(pf, 'utf8').replace(KEYV, '<KEY>').replace(/\s+/g, ' ') : '(no probe file)')); }
  // old snapshot with the key + a symlink case
  mkdirSync(snapDir, { recursive: true }); writeFileSync(join(snapDir, 'old-before.sh'), 'declare -x DEEPSEEK_API_KEY=' + KEYV + '\n');
  out('  planted an old snapshot file with the key: now [' + snaps() + ']');
  const rc = fy(TREE, ['restart', id]); await sleep(18000); out('  Restart CLI: exit ' + rc.code + '; snapshot files now [' + snaps() + ']; the old planted file gone: ' + (!snaps().includes('old-before.sh')) + '; key in files: [' + (findKey() || 'none') + ']');
  const m2 = fy(TREE, ['send', id, 'MK-K3 after restart']); out('  message after restart: exit ' + m2.code + ', answer after ' + (await waitK(id, 'MK-K3')) + ' ms; key header ok on ' + authSeen.filter(x => x).length + '/' + authSeen.length);
  { const tgt = join(ROOT_DIR, 'link-target'); mkdirSync(tgt, { recursive: true }); writeFileSync(join(tgt, 'keep-me.sh'), 'made-up target file\n'); rmSync(snapDir, { recursive: true, force: true }); symlinkSync(tgt, snapDir);
    const rc2 = fy(TREE, ['restart', id]); await sleep(18000); let isLink = false; try { isLink = ls2(snapDir).isSymbolicLink(); } catch { /* none */ } out('  symlink case: Restart CLI exit ' + rc2.code + '; snapshot path is still a link: ' + isLink + '; the target file stays: ' + existsSync(join(tgt, 'keep-me.sh')) + '; snapshots now [' + snaps() + ']; key in files: [' + (findKey() || 'none') + ']'); }
  const sp = fy(TREE, ['stop', 'orphan', id, '--yes']); await sleep(6000); const rs = fy(TREE, ['resume', id, 'MK-K4 revived']); out('  stop then resume: stop exit ' + sp.code + ', resume exit ' + rs.code + '; answer after ' + (await waitK(id, 'MK-K4')) + ' ms; snapshots [' + snaps() + ']; key in files: [' + (findKey() || 'none') + ']; key header ok on ' + authSeen.filter(x => x).length + '/' + authSeen.length);
  if (process.env.UT_CBIN_NEW !== undefined) { const NB = process.env.UT_CBIN_NEW; out('  before the swap, GET /v1/restarts: ' + JSON.stringify((await call('GET', '/v1/restarts')).json).slice(0, 300)); await stopDaemon('SIGTERM'); process.env.UT_CBIN = NB; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(NB, 'fy'), join(BIN, 'fy')); const up3 = await startDaemon('rpten-swap', TREE); out('  daemon swapped to ' + NB.split('/').pop()?.slice(0, 10) + ' ready=' + up3.ready); await sleep(25000); const rr = (await call('GET', '/v1/restarts')).json; out('  after the swap, GET /v1/restarts: ' + JSON.stringify(rr).slice(0, 600)); out('  ferret state: ' + String((await call('GET', '/v1/ferrets/' + id)).json?.state ?? '?') + '; its status line: ' + fy(TREE, ['status', id]).out.replace(/\s+/g, ' ').slice(0, 300)); }
  out('  fy restart (any ferret needing one?): ' + fyk(['restart', '--help']).slice(0, 0) + (fy(TREE, ['restart']).out + '').replace(/\s+/g, ' ').slice(0, 240));
}
if (ROWS.includes('e29')) {
  out('--- 4807: the ACP card, a made-up ACP program (opencode over ACP)');
  const cbk = process.env.UT_CBIN as string;
  const here = import.meta.dir;
  const logf = join(process.env.UT_ROOT as string, 'fake-acp.log');
  writeFileSync(join(BIN, 'copilot'), '#!/bin/sh\ncase "$1" in --version|-v|version) echo "GitHub Copilot CLI 1.0.121"; exit 0;; esac\nFAKE_ACP_LOG=' + logf + ' exec ' + process.execPath + ' ' + join(here, 'fake-acp.ts') + '\n', { mode: 0o755 });
  const fyk = (args: string[], env: Record<string, string> = {}): string => { const r = run([join(cbk, 'fy'), ...args], { cwd: PROJ, env: { ...envFor(), ...env }, timeoutMs: 120000 }); return (r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 400); };
  const confirmAll = async (): Promise<number> => { let n = 0; for (const u = Date.now() + 7000; Date.now() < u; ) { const st = (await call('GET', '/v1/config/status')).json; const h: any[] = Array.isArray(st?.pending) ? st.pending : []; for (const i of h) { await call('POST', '/v1/config/confirm', { path: i.path, etag: i.etag }); n++; } if (h.length > 0) { await sleep(400); continue; } await sleep(300); } return n; };
  out('  login add: ' + fyk(['login', 'add', 'github-copilot-api-key', '--from-env'], { COPILOT_GITHUB_TOKEN: 'ghp_madeup' + crypto.randomUUID().replace(/-/g, '') }).slice(0, 220));
  out('  logins: ' + fyk(['login', 'ls']).slice(0, 300));
  { const lid = (fyk(['login', 'ls']).match(/(codex-github-copilot-api-key)/i) ?? [])[1] ?? 'github-copilot-api-key'; out('  runtime add oc1: ' + fyk(['runtime', 'add', 'oc1', '--login', lid, '--harness', 'copilot', '-y']).slice(0, 300)); }
  { const rf = join(HOME, 'config', 'runtimes', 'oc1.yaml'); if (existsSync(rf)) { { const j = JSON.parse(readFileSync(rf, 'utf8')); j.channel = 'protocol'; writeFileSync(rf, JSON.stringify(j, null, 2) + '\n'); } } out('  runtime file: ' + (existsSync(rf) ? readFileSync(rf, 'utf8').replace(/\n/g, ' | ').slice(0, 300) : 'MISSING')); writeFileSync(join(HOME, 'config', 'harness-copilot.yaml'), 'permissionMode: auto\n'); }
  await confirmAll(); out('  runtimes: ' + fyk(['runtimes']).slice(0, 300));
  const logTail = (): string => existsSync(logf) ? readFileSync(logf, 'utf8') : '';
  const cases: [string, 'allow' | 'deny'][] = [['whole', 'allow'], ['editwhole', 'allow'], ['pathonly', 'allow'], ['toolong', 'deny'], ['hidden', 'deny'], ['hiddentitle', 'deny'], ['unsaid', 'deny'], ['cmdpath', 'deny']];
  const only = (process.env.UT_ONLY ?? '').split(',').filter(x => x !== '');
  for (const [name, expect] of cases.filter(c => only.length === 0 || only.includes(c[0]))) {
    const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'copilot', mode: 'interactive', runtime: 'oc1', name: 'Acp' + name, prompt: 'MK-' + name + ' hello' });
    const id = String(r0.json?.id ?? ''); out('  [' + name + '] ferret ' + id + ' HTTP ' + r0.status + (r0.status >= 300 ? ' ' + r0.text.slice(0, 300) : '')); if (r0.status >= 300) break;
    await sleep(8000); fy(TREE, ['send', id, 'CASE ' + name]);
    let req: any; for (let i = 0; i < 40; i++) { const g = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; if (g?.permissionRequest) { req = g.permissionRequest; break; } await sleep(1000); }
    if (req === undefined) { out('  [' + name + '] request seen: NONE; agent log: ' + logTail().replace(/\s+/g, ' ').slice(-200)); continue; }
    out('  [' + name + '] card: tool=' + req.tool + ' action=' + req.action + ' what=' + JSON.stringify(req.what ?? null).slice(0, 420) + ' detail=' + JSON.stringify(req.detail ?? null).slice(0, 300) + ' question=' + JSON.stringify(req.question ?? null).slice(0, 260));
    const opts: any[] = Array.isArray(req.options) ? req.options : []; out('  [' + name + '] options: ' + opts.map(o => (o.number ?? '?') + ':' + (o.kind ?? '?') + ':' + String(o.label ?? '').slice(0, 30)).join(' | '));
    const allowOpt = opts.find(o => o.kind === 'allow');
    out('  [' + name + '] word terminal anywhere on the card: ' + (/terminal/i.test(JSON.stringify(req)) ? 'YES' : 'no') + '; what length ' + String(req.what ?? '').length + '; allow row: ' + (allowOpt ? 'yes' : 'NONE'));
    if (allowOpt === undefined) { for (const n of [3, 0, 99]) { const rx = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, number: n }); out('  [' + name + '] Allow by hand, number ' + n + ': HTTP ' + rx.status + ' ' + rx.text.slice(0, 220)); } const ry = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, optionId: 'allow-once' } as any); out('  [' + name + '] Allow by hand, optionId allow-once: HTTP ' + ry.status + ' ' + ry.text.slice(0, 220)); const still = (await call('GET', '/v1/ferrets/' + id + '/prompt')).json; out('  [' + name + '] card still open after the refused tries: ' + (still?.permissionRequest ? 'yes' : 'NO')); }
    const ra = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'choice', requestId: req.id, number: allowOpt?.number ?? 1 }); out('  [' + name + '] Allow sent by hand: HTTP ' + ra.status + ' ' + ra.text.slice(0, 200));
    if (ra.status >= 300) { const rd = await call('POST', '/v1/ferrets/' + id + '/permission', { kind: 'deny', requestId: req.id }); out('  [' + name + '] then Deny: HTTP ' + rd.status + ' ' + rd.text.slice(0, 120)); }
    await sleep(5000); const lt = logTail().split('\n').filter(l => l.includes('"case":"' + name + '"')).pop() ?? '(no answer logged)'; out('  [' + name + '] what the agent was answered: ' + lt.slice(0, 200) + ' | expected ' + expect);
  }
}
if (ROWS.includes('e28')) {
  out('--- explore: how to make an opencode ACP ferret');
  const cbx = process.env.UT_CBIN as string;
  const fyx = (args: string[]): string => { const r = run([join(cbx, 'fy'), ...args], { cwd: PROJ, env: envFor(), timeoutMs: 60000 }); return (r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 4000); };
  const pr = run([join(cbx, 'fy'), 'login', 'presets'], { cwd: PROJ, env: envFor(), timeoutMs: 60000 }); const prt = pr.out.split('\n'); let sec = ''; for (const l of prt) { if (!l.startsWith(' ') && l.trim() !== '') sec = l.trim(); if (/opencode|copilot|kiro|dsh|bring/i.test(sec + l)) out('  PRESET[' + sec.slice(0, 20) + '] ' + l.slice(0, 200)); }
  for (const a of [['runtime', 'scan'], ['login', 'add', '--help'], ['runtime', 'add', '--help'], ['runtimes'], ['logins'], ['harness', '--help'], ['runtime', 'add', 'ocx', '--login', 'codex-you', '--harness', 'opencode', '-y']]) out('  fy ' + a.join(' ') + ' => ' + fyx(a).slice(0, 2500));
}
if (ROWS.includes('e25') && PROG === 'cx') {
  out('--- H4: Codex ferret started on the OLD build, daemon swapped to the NEW build, a message once');
  const NEWB = process.env.UT_CBIN_NEW as string;
  const waitR = async (id: string, mk: string): Promise<number> => { const t0 = Date.now(); for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '120']).out.includes('REPLY(' + mk + ')')) return Date.now() - t0; await sleep(1000); } return -1; };
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Oldcx', prompt: 'MK-F3 first task' });
  const oid = String(r0.json?.id ?? ''); out('old build ' + (process.env.UT_CBIN as string).split('/').pop()?.slice(0, 10) + ': ferret ' + oid + ' HTTP ' + r0.status + '; first answer after ' + await waitR(oid, 'MK-F3') + ' ms');
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = NEWB; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(NEWB, 'fy'), join(BIN, 'fy'));
  const up2 = await startDaemon('rpten-swap', TREE); out('swapped to ' + NEWB.split('/').pop()?.slice(0, 10) + ': daemon ready=' + up2.ready); await sleep(25000);
  out('ferret after the swap: state ' + String((await call('GET', '/v1/ferrets/' + oid)).json?.state ?? '?') + ' (no Restart CLI)');
  const m1 = fy(TREE, ['send', oid, 'MK-F3-MSG one message after the swap']); out('send -> exit ' + m1.code + '; answer after ' + await waitR(oid, 'MK-F3-MSG') + ' ms');
  await sleep(8000);
  out('times each message stood inside ONE model request (max): ' + ['MK-F3', 'MK-F3-MSG'].map(t => t + ' x' + (occ.get(t) ?? 0)).join(', ') + ' (want 1 each)');
  out('requests with the swap message as newest text: ' + seen.filter(x => x.mk === 'MK-F3-MSG' && (x.first || x.fresh)).length);
  const rc = fy(TREE, ['restart', oid]); await sleep(15000); out('Restart CLI -> exit ' + rc.code + '; state ' + String((await call('GET', '/v1/ferrets/' + oid)).json?.state ?? '?'));
  const m2 = fy(TREE, ['send', oid, 'MK-F3-AFTER after restart']); out('send -> exit ' + m2.code + '; answer after ' + await waitR(oid, 'MK-F3-AFTER') + ' ms; x' + (occ.get('MK-F3-AFTER') ?? 0));
}
if (ROWS.includes('e23')) {
  out('--- 4715: a restart keeps the port and host the old daemon had');
  const cb = process.env.UT_CBIN as string;
  const bare = (): Record<string, string> => { const e = { ...envFor() } as Record<string, string | undefined>; delete e.FY_PORT; delete e.FY_URL; return e as Record<string, string>; };
  const bfy = (a: string[]): string => { const r = run([join(cb, 'fy'), ...a], { cwd: PROJ, env: bare(), timeoutMs: 150000 }); return 'exit ' + r.code + ': ' + (r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 380); };
  const recf = join(HOME, 'run/daemon.json');
  const rec = (): string => { try { const j = JSON.parse(readFileSync(recf, 'utf8')); return 'port ' + j.port + ' host ' + j.host + ' pid ' + j.pid; } catch { return '(no run record)'; } };
  const recPort = (): number => { try { return JSON.parse(readFileSync(recf, 'utf8')).port; } catch { return -1; } };
  const free = async (): Promise<number> => { const l = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } }); const p = l.port; l.stop(true); return p; };
  const spawnFyd = (args: string[], home = HOME, extra: Record<string, string> = {}): void => { const e = { ...bare(), FY_HOME: home, ...extra }; Bun.spawn({ cmd: [join(cb, 'fyd'), ...args], env: e, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref(); };
  const waitRec = async (ms = 60000): Promise<void> => { const t = Date.now(); while (Date.now() - t < ms) { if (recPort() > 0) { try { const r = await fetch('http://' + (JSON.parse(readFileSync(recf, 'utf8')).host) + ':' + recPort() + '/v1/health'); if (r.status > 0) return; } catch { /* not yet */ } } await sleep(500); } };
  const ssOwn = (p: number): string => { const r = Bun.spawnSync(['bash', '-c', 'ss -ltnp 2>/dev/null | grep ":' + p + ' " | head -2 | tr -s " " | cut -c1-160'], { stdout: 'pipe' }); return r.stdout.toString().trim() || '(nothing listens)'; };
  const adminCall = async (port: number, host: string, path: string): Promise<string> => { try { const token = readFileSync(join(HOME, 'state/gate/admin-token'), 'utf8').trim(); const r = await fetch('http://' + host + ':' + port + path, { headers: { authorization: 'Bearer ' + token } }); return 'HTTP ' + r.status; } catch (e) { return 'no answer (' + String(e).slice(0, 60) + ')'; } };
  const ferretState = (id: string): string => { const r = run([join(cb, 'fy'), 'ps'], { cwd: PROJ, env: { ...bare(), FY_PORT: String(recPort()), FY_URL: 'http://' + (() => { try { return JSON.parse(readFileSync(recf, 'utf8')).host; } catch { return '127.0.0.1'; } })() + ':' + recPort() } }); const line = (r.out || '').split('\n').find(l => l.includes(id.slice(-8))) ?? '(ferret not listed)'; return line.replace(/\s+/g, ' ').slice(0, 160); };
  const sendAt = (id: string, text: string): string => { const r = run([join(cb, 'fy'), 'send', id, text], { cwd: PROJ, env: { ...bare(), FY_PORT: String(recPort()) } }); return 'exit ' + r.code; };
  const P0 = recPort(); out('start: daemon from the setup by FY_PORT, ' + rec());
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'E23', prompt: 'NEST MK-E23 go' }); const fid = String(r0.json?.id ?? ''); out('  ferret: HTTP ' + r0.status + ' ' + fid);
  await sleep(10000); out('  ferret now: ' + ferretState(fid));
  const step = async (label: string, args: string[]): Promise<void> => { const before = rec(); const r = bfy(args); await sleep(1500); await waitRec(30000); out('  [' + label + '] before ' + before + ' | ' + r + ' | after ' + rec() + ' | ferret ' + ferretState(fid)); };
  out('7457 now: ' + ssOwn(7457));
  await step('1 env-set port, default host: fy daemon restart (shell without FY_PORT)', ['daemon', 'restart']);
  await step('2 stop', ['daemon', 'stop']); await step('2 start', ['daemon', 'start']);
  // 3 flag + host not default
  bfy(['daemon', 'stop']); await sleep(2000); const P1 = await free(); spawnFyd(['--port', String(P1), '--host', '127.0.0.2']); await waitRec(60000); out('  3 started by FLAG --port ' + P1 + ' --host 127.0.0.2: ' + rec() + ' | health ' + await adminCall(P1, '127.0.0.2', '/v1/health'));
  await step('3 flag+host: fy daemon restart', ['daemon', 'restart']); out('  3 answers at ' + P1 + ' on 127.0.0.2: ' + await adminCall(P1, '127.0.0.2', '/v1/health') + '; on 127.0.0.1: ' + await adminCall(P1, '127.0.0.1', '/v1/health'));
  await step('3 flag+host: stop', ['daemon', 'stop']); await step('3 flag+host: start', ['daemon', 'start']);
  out('  3 ferret answers a message after: ' + sendAt(fid, 'MK-E23-AFTER hello'));
  // 4 config: daemon running on a flag port, file names the SAME port+host (no held edit), stop, start with 7457 held by another program
  bfy(['daemon', 'stop']); await sleep(2000); const P2 = await free(); spawnFyd(['--port', String(P2)]); await waitRec(60000); out('  4 daemon by flag: ' + rec());
  mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config/connections.yaml'), 'direct:\n  host: 127.0.0.1\n  port: ' + P2 + '\n'); await sleep(4000); out('  4 config written (same port, host)');
  await step('4 config: fy daemon restart', ['daemon', 'restart']);
  bfy(['daemon', 'stop']); await sleep(2000); out('  4 stopped, run record: ' + rec()); await step('4 config only (no flag, no env): fy daemon start', ['daemon', 'start']);
  // 5 a RUNNING daemon on P; a foreign program holds Q; the shell names FY_PORT=Q for the restart; also the old port taken meanwhile
  { const P5 = await free(); spawnFyd(['--port', String(P5)]); await waitRec(60000); out('  5 daemon running by flag: ' + rec() + ' | ferret ' + ferretState(fid));
    const Q = await free(); const foreign = Bun.listen({ hostname: '127.0.0.1', port: Q, socket: { data() {} } }); out('  5 a foreign program holds ' + Q);
    const pidB = rec(); const r5 = run([join(cb, 'fy'), 'daemon', 'restart'], { cwd: PROJ, env: { ...bare(), FY_PORT: String(Q) }, timeoutMs: 150000 }); out('  5 FY_PORT=' + Q + ' fy daemon restart: exit ' + r5.code + ': ' + (r5.out + ' ' + r5.err).replace(/\s+/g, ' ').trim().slice(0, 600));
    out('  5 after: before ' + pidB + ' | now ' + rec() + ' | ferret ' + ferretState(fid) + ' | health at P ' + await adminCall(recPort(), '127.0.0.1', '/v1/health')); foreign.stop(true);
    // old port taken by a foreign program while this home is STOPPED: a plain start
    const P6 = recPort(); bfy(['daemon', 'stop']); await sleep(2500); const f2 = Bun.listen({ hostname: '127.0.0.1', port: P6, socket: { data() {} } }); out('  5b foreign program holds the old port ' + P6 + ' while stopped; fy daemon start: ' + bfy(['daemon', 'start']) + ' | run record ' + rec()); f2.stop(true);
    out('  5b help of start: ' + bfy(['daemon', 'start', '--help']));
    spawnFyd(['--port', String(P6)]); await waitRec(60000); }
  // 6 another Ferretry (other home) on 7457 is untouched
  const held6 = ssOwn(7457); out('  6 7457 held by: ' + held6.slice(0, 120) + ' (a foreign Ferretry daemon of another home, not mine)');
  await step('6 restart of this home while that one holds 7457', ['daemon', 'restart']); out('  6 7457 after: ' + ssOwn(7457).slice(0, 120) + ' | unchanged: ' + (held6 === ssOwn(7457)));
  out('fy update (a made-up step): NOT WALKED here: ' + bfy(['update', '--check']));
}
if (ROWS.includes('e22')) {
  out('--- 4723: a shell lock goes with its file, REAL nix, real Claude Code on a made-up model');
  const SHN = 'cc-env';
  const nixReal = '/nix/var/nix/profiles/default/bin/nix';
  out('nix: ' + Bun.spawnSync([nixReal, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim());
  const sh = (a: string[]): string => { const r = fy(TREE, a); return 'exit ' + r.code + ': ' + (r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 420); };
  const fileOf = (n: string): string => join(HOME, 'config/shells', n + '.yaml');
  const lockOf = (n: string): string => join(HOME, 'state/shells/locks', n + '.json');
  const has = (p: string): string => (existsSync(p) ? 'yes' : 'no');
  const state = (label: string): void => { out('  [' + label + '] file ' + has(fileOf(SHN)) + ', lock ' + has(lockOf(SHN)) + (existsSync(lockOf(SHN)) ? ' packages ' + (/"packages":\s*\[[^\]]*\]/.exec(readFileSync(lockOf(SHN), 'utf8'))?.[0] ?? '?').replace(/\s+/g, ' ') : '') + '; fy shell ls: ' + sh(['shell', 'ls']).slice(0, 200)); };
  const allow = async (): Promise<number> => { const st = await call('GET', '/v1/config/status'); const held = ((st.json?.pending ?? []) as { path: string; etag: string }[]).filter(i => i.path.startsWith('shells')); for (const i of held) await call('POST', '/v1/config/confirm', { path: i.path, etag: i.etag }); return held.length; };
  const refuse = async (): Promise<number> => { const st = await call('GET', '/v1/config/status'); const held = ((st.json?.pending ?? []) as { path: string; etag: string }[]).filter(i => i.path.startsWith('shells')); for (const i of held) await call('POST', '/v1/config/discard', { path: i.path, etag: i.etag }); return held.length; };
  const probe = async (id: string, tag: string): Promise<string> => { const file = join(process.env.UT_ROOT as string, 'probe-' + tag + '.txt'); if (tag !== 's1') fy(TREE, ['send', id, 'SH-PROBE ' + tag]); for (let i = 0; i < 90 && !existsSync(file); i++) await sleep(1000); return existsSync(file) ? readFileSync(file, 'utf8').trim() : '(no probe file)'; };
  const startOn = async (name: string, tag: string): Promise<string> => { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name, prompt: 'SH-PROBE ' + tag + ' go' }); out('  start ' + name + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160)); return String(r.json?.id ?? ''); };
  const meta = Bun.spawnSync([nixReal, 'flake', 'prefetch', '--json', 'github:NixOS/nixpkgs/50ab793786d9de88ee30ec4e4c24fb4236fc2674'], { stdout: 'pipe', stderr: 'pipe' });
  let REV = '', HASH = ''; try { const j = JSON.parse(meta.stdout.toString()); REV = j.locked?.rev ?? '50ab793786d9de88ee30ec4e4c24fb4236fc2674'; HASH = j.hash ?? j.locked?.narHash ?? ''; } catch { /* none */ }
  out('nixpkgs pin: rev ' + REV.slice(0, 10) + ' hash ' + HASH.slice(0, 12) + (meta.exitCode !== 0 ? ' (metadata exit ' + meta.exitCode + ': ' + meta.stderr.toString().slice(0, 150) + ')' : ''));
  const addApp = async (packages: string[]): Promise<string> => { const r = await call('POST', '/v1/shells', { name: SHN, item: { packages, nixpkgs: { rev: REV, narHash: HASH }, floating: false } }); let note = 'POST /v1/shells -> ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120); if (r.status === 202) { await sleep(1500); const a = await allow(); const rl = await call('POST', '/v1/shells/' + SHN + '/relock', { expectedHash: HASH }); note += ' | Allow ' + a + ' | relock -> ' + rl.status + ' ' + JSON.stringify(rl.json).slice(0, 100); } return note; };
  out('add (the app route): ' + await addApp(['hello'])); await sleep(2000);
  out('build: ' + sh(['shell', 'build', SHN])); state('A shell made, hello');
  const f1 = await startOn('S1', 's1'); out('  1a ferret on the shell (app-made): ' + await probe(f1, 's1'));
  out('  Restart CLI: ' + sh(['restart', f1])); await sleep(10000); out('  1a after Restart CLI: ' + await probe(f1, 's2'));
  await stopDaemon('SIGTERM'); const dA = await startDaemon('rpten-sh1', TREE); out('  daemon restarted ready=' + dA.ready); await sleep(8000); state('after daemon restart');
  out('  restart ferret: ' + sh(['restart', f1])); await sleep(15000); out('  1a after a daemon restart + Restart CLI: ' + await probe(f1, 's3'));
  // 1b: the shell as FILES put there by hand (as from a repository)
  const y = readFileSync(fileOf(SHN), 'utf8'), l = readFileSync(lockOf(SHN), 'utf8');
  await stopDaemon('SIGTERM'); rmSync(fileOf(SHN)); rmSync(lockOf(SHN)); const dB = await startDaemon('rpten-sh2', TREE); out('  daemon up with no file/lock ready=' + dB.ready); await sleep(3000); await allow(); state('files taken away while off');
  await stopDaemon('SIGTERM'); writeFileSync(fileOf(SHN), y); writeFileSync(lockOf(SHN), l); const dC = await startDaemon('rpten-sh3', TREE); out('  files put back by hand, daemon ready=' + dC.ready); await sleep(5000); await allow(); state('1b files from "git"');
  const f2 = await startOn('S2', 's4'); out('  1b ferret on the by-hand shell: ' + await probe(f2, 's4'));
  // 2: Remove (the file goes, held), Allow, same name other tool, Allow
  rmSync(fileOf(SHN)); await sleep(3000); const heldN = await allow(); out('  2 file deleted: held removals allowed=' + heldN); await sleep(3000); state('2 after Remove + Allow');
  out('  2 add same name, cowsay: ' + await addApp(['cowsay'])); await sleep(2000); state('2 same name, cowsay');
  out('  2 shell show: ' + sh(['shell', 'show', SHN]));
  const f3 = await startOn('S3', 's5'); out('  2 ferret after Allow (NEW tool = cowsay, not hello): ' + await probe(f3, 's5'));
  // 3: a held Remove that is refused keeps the lock
  state('3 before'); rmSync(fileOf(SHN)); await sleep(3000); out('  3 held removal now: refused=' + await refuse()); await sleep(3000); state('3 after the removal was refused');
  const f4 = await startOn('S4', 's6'); out('  3 ferret after the refused Remove: ' + await probe(f4, 's6'));
  // 4: the held way in: file deleted, Allow, the SAME name written by hand with OTHER content (a held save), Allow, start
  rmSync(fileOf(SHN)); await sleep(3000); out('  4 file deleted, Allow: ' + await allow()); await sleep(3000); state('4 after Remove + Allow');
  writeFileSync(fileOf(SHN), 'packages:\n  - hello\nnixpkgs:\n  rev: ' + REV + '\n  narHash: ' + HASH + '\napprovedHash: ' + HASH + '\n'); await sleep(3000); out('  4 same name written by hand with hello (held), Allow: ' + await allow()); await sleep(4000); state('4 same name, hello, held then allowed');
  out('  4 shell show: ' + sh(['shell', 'show', SHN]));
  const f5 = await startOn('S5', 's7'); out('  4 ferret (NEW content = hello, the old lock said cowsay): ' + await probe(f5, 's7')); state('4 after the start');
  // what the ferret started BEFORE the relock was told (words): every file of its session folder that names the shell
  const told = (id: string): string => { const out2: string[] = []; const walk = (d: string, depth: number): void => { if (depth > 5) return; let names: string[] = []; try { names = readdirSync(d); } catch { return; } for (const n of names) { const p = join(d, n); let st; try { st = lstatSync(p); } catch { continue; } if (st.isDirectory()) walk(p, depth + 1); else if (st.size < 400000 && /\.(md|json|txt|jsonl)$/.test(n)) { try { const t = readFileSync(p, 'utf8'); for (const m of t.matchAll(/[^\n]{0,160}(not locked|relock|shell "?cc-env)[^\n]{0,240}/gi)) out2.push(n + ': ' + m[0].replace(/\s+/g, ' ')); } catch { /* skip */ } } } }; for (const root of [join(HOME, 'state/sessions', id), join(HOME, 'state/ferrets', id)]) walk(root, 0); return out2.slice(0, 6).join(' || ') || '(no line naming the shell found in its session files)'; };
  out('  5 what the ferret started before the relock was told: ' + told(f5));
  out('  5 fy shell relock cc-env: ' + sh(['shell', 'relock', SHN]));
  state('5 after relock'); out('  5 shell show: ' + sh(['shell', 'show', SHN]));
  const f6 = await startOn('S6', 's8'); out('  5 next ferret after the relock (hello = the NEW tool): ' + await probe(f6, 's8')); out('  5 what it was told: ' + told(f6)); state('5 after the next start');
}
if (ROWS.includes('e21')) {
  out('--- A: restart the daemon with Ferretry\'s OWN copy of Claude Code only (not on PATH); first auto start within 20 s; and one 2 minutes after');
  const rd = (p: string): string => { try { return readFileSync(p, 'utf8').replace(/\s+/g, ' ').slice(0, 240); } catch { return '(no file)'; } };
  const man = join(HOME, 'fleet/manifest.json'), ids = join(HOME, 'fleet/ids.json');
  const rtn = (): string => fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 200);
  const press = async (label: string): Promise<void> => { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: label, prompt: 'MK-' + label + ' first words' }); out('  start ' + label + ': HTTP ' + r.status + ' ' + JSON.stringify(r.json).replace(/\s+/g, ' ').slice(0, 260)); };
  out('before: runtimes: ' + rtn()); out('before: manifest ' + rd(man) + ' | ids ' + rd(ids));
  await press('E21first'); await sleep(15000);
  for (const [round, wait, doPress] of [['r1', 5, true], ['r2', 120, true]] as const) {
    await stopDaemon('SIGTERM');
    out('== restart ' + round); const t0 = Date.now(); const up3 = await startDaemon('rpten-r' + round, TREE); out('  daemon ready=' + up3.ready + ' after ' + Math.round((Date.now() - t0) / 1000) + ' s');
    const t1 = Date.now();
    for (const at of [1, 3, 5, 10, 20]) { while (Date.now() - t1 < at * 1000) await sleep(200); out('  +' + at + ' s: runtimes ' + rtn() + ' | manifest ' + rd(man) + ' | ids ' + rd(ids)); if (round === 'r1' && at === 5) await press('E21r1at5'); }
    if (wait === 120) { while (Date.now() - t1 < 60000) await sleep(500); out('  +60 s: runtimes ' + rtn() + ' | manifest ' + rd(man) + ' | ids ' + rd(ids)); while (Date.now() - t1 < 120000) await sleep(500); out('  +120 s: runtimes ' + rtn() + ' | manifest ' + rd(man) + ' | ids ' + rd(ids)); await press('E21' + round + 'p120'); }
    await sleep(15000);
  }
  out('fyd log warnings: ' + (() => { let n = ''; try { const dir = join(HOME, 'logs'); for (const fl of readdirSync(dir)) if (/fyd/.test(fl)) { const t = readFileSync(join(dir, fl), 'utf8'); n += (t.match(/could not be checked|not ready yet|no account is published/g) ?? []).length + ' '; } } catch { /* none */ } return n; })());
}
if (ROWS.includes('e20')) {
  out('--- A3: a ferret started on the OLD build, daemon swapped to the NEW build, NO Restart CLI');
  const NEWB = process.env.UT_CBIN_NEW as string;
  const ownerFy = (args: string[]): string => { const r = run([join(process.env.UT_CBIN as string, 'fy'), ...args], { cwd: PROJ, env: envFor() }); return `exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 600)}`; };
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Oldrules', prompt: 'MK-OLD first words' });
  const oid = String(r0.json?.id ?? ''); out(`old build ${(process.env.UT_CBIN as string).split('/').pop()?.slice(0, 10)}: ferret ${oid} HTTP ${r0.status}`);
  await sleep(20000);
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = NEWB; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(NEWB, 'fy'), join(BIN, 'fy'));
  const up2 = await startDaemon('rpten-swap', TREE); out(`swapped to ${NEWB.split('/').pop()?.slice(0, 10)}: daemon ready=${up2.ready}`);
  await sleep(25000);
  const st2 = String((await call('GET', `/v1/ferrets/${oid}`)).json?.state ?? '?'); out(`ferret after the swap: state ${st2} (no Restart CLI)`);
  out('owner view of the agenda before: ' + ownerFy(['agenda', 'all']));
  if (PROG === 'cc') {
    const m = fy(TREE, ['send', oid, 'MK-A3 please raise the agenda items']); out(`send -> exit ${m.code}`);
    for (let i = 0; i < 150 && a3Out.length < 2; i++) await sleep(1000);
    await sleep(8000);
    a3Out.forEach((t, i) => out(`  step ${i} result the ferret read: ${t.replace(/\\n/g, " | ").slice(0, 5000)}`));
    out('owner view of the agenda after (items of that ferret): ' + ownerFy(['agenda', '--session', oid, 'ls']));
    out('owner view A1 whole: ' + ownerFy(['agenda', '--session', oid, 'show', 'A1']));
    out('owner view (topic agenda): ' + ownerFy(['topic', 'agenda']));
    out('owner view (agenda help): ' + ownerFy(['agenda', '--help']));
    out('owner view (asks): ' + ownerFy(['asks']));
  } else {
    const fenv = ferretEnv2(oid);
    out(`ferret's own environment found: ${fenv === undefined ? 'NO' : 'yes'}`);
    const as = (args: string[]): string => { const r = run([join(NEWB, 'fy'), ...args], { cwd: PROJ, env: { PATH: `${BIN}:/usr/bin:/bin`, HOME: USER_HOME, LANG: 'C.UTF-8', ...Object.fromEntries(Object.entries(fenv ?? {}).filter(([k]) => /^FY_/.test(k))), FY_HOME: HOME, FY_URL: envFor().FY_URL as string, FY_PORT: envFor().FY_PORT as string } }); return `exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 600)}`; };
    out('  agenda add (old flags): ' + as(['agenda', 'add', '-k', 'question', '--title', 'Which jam flavour for the shop?', '--about', 'Dolores wants one flavour first', '--need', 'Pick one flavour']));
    const idm = /A\d+/.exec(as(['agenda', 'all']))?.[0] ?? '';
    out('  ids: ' + idm);
    out('  agenda patch: ' + as(['agenda', 'patch', idm, '--title', 'x']));
    out('  agenda answer: ' + as(['agenda', 'answer', idm, 'strawberry']));
    out('  second near question: ' + as(['agenda', 'add', '-k', 'question', '--title', 'Which jam flavour for the shop?', '--about', 'asking again', '--need', 'Pick one flavour']));
    out('owner view of the agenda after: ' + ownerFy(['agenda', 'all']));
  }
}
if (ROWS.some(r => r === 'e10' || r === 'e11')) {
  const r0 = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: 'Words ferret', prompt: 'MK-W first task' });
  const wid = String(r0.json?.id ?? ''); out(`words ferret ${wid} (HTTP ${r0.status})`);
  await sleep(15000);
  const fenv = ferretEnv(wid);
  out(`the ferret's own environment found: ${fenv === undefined ? 'NO (NOT LOOKED AT)' : 'yes (token never printed)'}`);
  const one = (who: 'ferret' | 'owner', args: string[]): string => {
    const env = who === 'ferret' ? { PATH: `${BIN}:/usr/bin:/bin`, HOME: USER_HOME, LANG: 'C.UTF-8', ...Object.fromEntries(Object.entries(fenv ?? {}).filter(([k]) => /^FY_/.test(k))), FY_HOME: HOME, FY_URL: envFor().FY_URL as string, FY_PORT: envFor().FY_PORT as string } : envFor();
    const r = run([fyBin, ...args], { cwd: PROJ, env });
    return `  [${who}] fy ${args.join(' ')} -> exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 420)}`;
  };
  if (ROWS.includes('e10')) {
    out('--- E10: budget as a ferret, shell add words');
    out(one('owner', ['login', 'budget', '--help']).slice(0, 700));
    const cfg0 = hashDir(join(HOME, 'config'));
    out(one('ferret', ['login', 'budget', runtime]));
    out(one('ferret', ['login', 'budget', runtime, '--json']));
    out(one('ferret', ['login', 'budget', runtime, '--daily-hard', '5']));
    out(`  config files hash before ${cfg0} / after the ferret's change ${hashDir(join(HOME, 'config'))} (same = nothing was changed)`);
    out(one('owner', ['login', 'budget', runtime, '--daily-hard', '5']));
    out(one('ferret', ['login', 'budget', runtime]));
    out(one('ferret', ['shell', 'add', 'walkshell', '--packages', 'hello', '--yes']));
    out(one('ferret', ['shell', 'relock', 'walkshell', '--yes']));
  }
  if (ROWS.includes('e11')) {
    out('--- E11: compact size words');
    for (const a of [[], ['250k'], ['250k'], [], ['50k'], ['abc'], ['1m'], ['500k'], ['inherit'], ['auto']]) out(one('owner', ['session', 'compact-at', wid, ...a]));
    out(one('owner', ['compact-at', wid]));
    out(one('owner', ['status', wid]).slice(0, 500));
  }
}
out('\nRP-TEN DONE');
server.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
void lstatSync;
process.exit(0);
