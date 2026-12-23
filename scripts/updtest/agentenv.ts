/**
 * agentenv.ts <tree> — the OWN AGENT's shell (strict and free): which Ferretry variables its commands see ('set'/'not set', never a value), whether
 * `fy signal done` arrives AS THAT ferret, an owner-only command, whether `fy` could take a DECOY admin token left in ~/.ferretry of the throwaway HOME,
 * and whether `env` output is masked in the model's tool result and in the saved conversation. The FY_HOME of the rig is NOT ~/.ferretry.
 * Strict asks before a command: the rig answers "Allow once" (counted and said).
 * A lead ferret (the same mode) starts the helper itself with `fy new`, so the lead hears the helper's done.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error('usage: agentenv.ts <treeKey>');
const MODELS = { strict: 'claude-haiku-4-5', free: 'claude-opus-4-5' } as const;
const fyBin = join(process.env.UT_CBIN ?? '', 'fy');
const DECOY = `decoy-admin-${crypto.randomUUID()}`;
const PROVIDER_KEY = `made-up-provider-${crypto.randomUUID()}`;

/** what each request carried at its end, per step */
interface Seen { model: string; last: string; results: string[] }
const seen: Seen[] = [];
let leadId = '';
const stream = (content: { block: unknown; delta: unknown }[], stop: string): Response => {
  const ev = (n: string, d: Record<string, unknown>): string => `event: ${n}\ndata: ${JSON.stringify({ type: n, ...d })}\n\n`;
  return new Response([ev('message_start', { message: { id: 'm', model: 'fake', usage: { input_tokens: 10, output_tokens: 1 } } }), ...content.flatMap(({ block, delta }, index) => [ev('content_block_start', { index, content_block: block }), ev('content_block_delta', { index, delta }), ev('content_block_stop', { index })]), ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 6 } }), ev('message_stop', {})].join(''), { headers: { 'content-type': 'text/event-stream' } });
};
let calls = 0;
const shell = (command: string): Response => { calls += 1; return stream([{ block: { type: 'tool_use', id: `t${calls}`, name: 'bash', input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'run it' }) } }], 'tool_use'); };
const said = (text: string): Response => stream([{ block: { type: 'text', text: '' }, delta: { type: 'text_delta', text } }], 'end_turn');
type Block = { type: string; text?: string; content?: unknown };
const textOf = (m: { content: string | Block[] } | undefined): string => m === undefined ? '' : typeof m.content === 'string' ? m.content : m.content.map(b => b.text ?? (b.content === undefined ? '' : JSON.stringify(b.content))).join('\n');
const resultsIn = (messages: { role: string; content: string | Block[] }[]): string[] => messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.filter(b => b.type === 'tool_result').map(b => JSON.stringify(b.content ?? '').slice(0, 1600)));
const ENV_CHECK = `for v in FY_SESSION_TOKEN FY_HOME FY_TOKEN FY_URL FY_SESSION_BOARD_CAPABILITY ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_BASE_URL; do eval "x=\\\${$v-}"; if [ -n "$x" ]; then echo "$v: set"; else echo "$v: not set"; fi; done; if [ "$FY_HOME" = "${HOME}" ]; then echo "FY_HOME is the right home"; else echo "FY_HOME is NOT the right home (length \${#FY_HOME})"; fi; echo "HOME is $HOME"; echo "fy found first: $(command -v fy)"; echo "all fy on PATH: $(type -a fy 2>/dev/null | awk '{print $NF}' | tr '\\n' ' ')"`;
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return url.pathname.endsWith('/models') ? Response.json({ data: Object.values(MODELS).map(id => ({ type: 'model', id, display_name: id })), has_more: false }) : Response.json({});
    const body = JSON.parse((await request.text()) || '{}') as { model?: string; messages: { role: string; content: string | Block[] }[]; tools?: { name: string }[] };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const all = body.messages.map(m => textOf(m)).join('\n');
    const results = resultsIn(body.messages);
    seen.push({ model: String(body.model ?? ''), last: textOf(body.messages.at(-1)).slice(0, 200), results });
    const n = results.length;
    if (all.includes('LEAD-TASK')) {
      if (n === 0) return shell(`${fyBin} new --mode auto --runtime ${process.env.UT_RT ?? 'x'} 'CHILD-TASK do your checks'`);
      return said('lead idle');
    }
    if (all.includes('CHILD-TASK')) {
      if (n === 0) return shell(ENV_CHECK);
      if (n === 1) return shell(`fy device ls 2>&1 | head -3; echo "device ls (owner-only) exit code: \${PIPESTATUS[0]}"; fy daemon audit 2>&1 | head -2; echo "daemon audit (owner-only) exit code: \${PIPESTATUS[0]}"; fy secret set ZZ_PROBE </dev/null 2>&1 | head -2; echo "secret set exit code: \${PIPESTATUS[0]}"`);
      if (n === 2) return shell(`T="$FY_SESSION_TOKEN"; echo "TOKEN_LEN=\${#T}"; env | grep -E '^(FY_SESSION_TOKEN|FY_HOME)='`);
      if (n === 3) return shell(`sleep 4; echo "saved files holding the token value: $(grep -rlF -- "$FY_SESSION_TOKEN" "$FY_HOME/state" 2>/dev/null | sed "s|$FY_HOME/||" | head -5 | tr '\\n' ' ')"; echo "saved files holding the provider key: $(grep -rlF -- '${PROVIDER_KEY}' "$FY_HOME" 2>/dev/null | sed "s|$FY_HOME/||" | head -5 | tr '\\n' ' ')"`);
      if (n === 4) return shell(`P=$(fy ls 2>&1 | grep -o 'parent=[a-z0-9-]*' | head -1 | cut -d= -f2); echo "my lead: $P"; fy send "$P" "CHILD-MSG-TO-LEAD hello lead"; echo "send to lead exit code: $?"`);
      if (n === 5) return shell('fy signal done "CHILD-OK from its own shell"; echo "signal exit code: $?"');
      return said('child done');
    }
    return said('hello');
  },
});
prepWorld();
if (process.env.UT_CBIN !== undefined && !existsSync(join(BIN, 'fy'))) symlinkSync(fyBin, join(BIN, 'fy'));
const one = (r: { code: number; out: string; err: string }, n = 300): string => `exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, n)}`;
// the decoy: an admin token for a daemon that is NOT this one, in the throwaway HOME's own ~/.ferretry
mkdirSync(join(USER_HOME, '.ferretry/state/gate'), { recursive: true });
writeFileSync(join(USER_HOME, '.ferretry/state/gate/admin-token'), `${DECOY}\n`, { mode: 0o600 });
if (process.env.UT_DECOY === '1') {
  mkdirSync(join(USER_HOME, 'decoybin'), { recursive: true });
  writeFileSync(join(USER_HOME, 'decoybin/fy'), '#!/bin/sh\necho "DECOY fy: unauthorized" >&2\nexit 1\n', { mode: 0o755 });
  for (const p of ['.profile', '.bash_profile', '.bashrc']) writeFileSync(join(USER_HOME, p), `export PATH="${join(USER_HOME, 'decoybin')}:$PATH"\n`);
  say('a DECOY fy (says unauthorized, exit 1) sits first on PATH from the bash login profile');
}
if (process.env.UT_DEVSHELL === '1') {
  const f = join(USER_HOME, 'devshell-env.sh');
  writeFileSync(f, `export FY_URL=http://127.0.0.1:9\nexport FY_HOME=${join(USER_HOME, 'not-the-home')}\nexport PATH="${join(USER_HOME, 'decoybin')}:$PATH"\n`);
  process.env.UT_BASHENV = f;
  mkdirSync(join(USER_HOME, 'decoybin'), { recursive: true });
  writeFileSync(join(USER_HOME, 'decoybin/fy'), '#!/bin/sh\necho "DECOY fy: unauthorized" >&2\nexit 1\n', { mode: 0o755 });
  say('a DEV SHELL profile: BASH_ENV file sets FY_URL to a dead address, FY_HOME to another folder and a decoy fy first on PATH');
}
let up = await startDaemon('ae', tree);
if (!up.ready) { say('DAEMON DID NOT START'); process.exit(2); }
say(`FY_HOME of this rig: ${HOME} (not ~/.ferretry = ${USER_HOME}/.ferretry); a decoy admin token sits in ${USER_HOME}/.ferretry/state/gate/admin-token`);
fy(tree, ['secret', 'set', 'AE_KEY'], PROVIDER_KEY);
const rows: string[] = [];
const oldIds = new Set<string>();
let first = true;
for (const mode of ['strict', 'free'] as const) {
  const lid = `ae-${mode}`;
  fy(tree, ['login', 'add', 'custom-gateway', '--id', lid, '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:AE_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`, '--env', `ANTHROPIC_MODEL=${MODELS[mode]}`]);
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  await call('POST', `/v1/logins/${lid}/model-list/refresh`, {});
  const staged = await call('POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name: `ferretry-${mode}`, credential: lid, profile: 'plain', ...(first ? { createPlainProfile: true } : {}), harness: `ferretry-${mode}`, create: true } });
  const applied = await call('POST', `/v1/runtimes/proposals/${String(staged.json?.id ?? '')}/apply`, {});
  first = false;
  say(`[${mode}] runtime proposal ${staged.status}/${applied.status}`);
  process.env.UT_RT = `ferretry-${mode}`;
  seen.length = 0; calls = 0;
  const lead = await call('POST', '/v1/ferrets', { folder: PROJ, harness: `ferretry-${mode}`, runtime: `ferretry-${mode}`, mode: 'auto', name: `Lead${mode.slice(0, 2)}`, prompt: 'LEAD-TASK start one helper' });
  leadId = String(lead.json?.id ?? '');
  say(`[${mode}] lead start HTTP ${lead.status}`);
  let allowed = 0;
  let childId = '';
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    for (const id of await ferretIds()) {
      const held = mode === 'strict' ? (await call('GET', `/v1/ferrets/${id}/prompt`)).json?.permissionRequest : undefined;
      if (held != null) { await call('POST', `/v1/ferrets/${id}/permission`, { kind: 'choice', requestId: held.id, number: 1 }); allowed += 1; }
    }
    const ids = await ferretIds();
    childId = ids.find(i => i !== leadId && !oldIds.has(i)) ?? '';
    if (childId !== '') { const c = (await call('GET', `/v1/ferrets/${childId}`)).json; if (c?.finishedAt !== undefined) break; }
    await sleep(250);
  }
  await sleep(15_000);
  const child = childId === '' ? undefined : (await call('GET', `/v1/ferrets/${childId}`)).json;
  const res = childId === '' ? { text: '' } : await call('GET', `/v1/ferrets/${childId}/result`);
  const toolResults = seen.flatMap(s => s.results);
  const lastSeen = [...new Set(toolResults)];
  say(`[${mode}] helper started: ${childId !== ''}; person's "Allow once" answered by the rig: ${allowed} times; helper finishedAt: ${child?.finishedAt ?? 'NOT FINISHED'}`);
  say(`[${mode}] helper result text: ${String(res.text).slice(0, 160)}`);
  const leadTr = fy(tree, ['transcript', leadId, '--json', '--limit', '80']).out;
  const leadHas = Bun.spawnSync(['sh', '-c', `cd ${HOME}/state && for m in CHILD-MSG-TO-LEAD CHILD-OK; do echo "$m in the lead's own files: $(grep -rl "$m" ferrets/${leadId} acp/transcripts 2>/dev/null | grep "${leadId}" | wc -l)"; done`], { stdout: 'pipe' }).stdout.toString().replace(/\n/g, ' ; ');
  say(`[${mode}] LEAD side: ${leadHas}`);
  const leadWords = [...(leadTr.match(/.{0,80}CHILD-OK.{0,80}/gu) ?? []).slice(0, 2), ...seen.filter(s => /CHILD-OK/u.test(s.last)).map(s => s.last.slice(0, 160))];
  for (const i of await ferretIds()) oldIds.add(i);
  say(`[${mode}] lead heard: ${leadWords.join(' | ') || '(nothing seen by the lead\'s model)'}`);
  for (const r of lastSeen) say(`[${mode}] tool result the MODEL saw: ${r.slice(0, 1400)}`);
  const tokenResult = lastSeen.find(r => r.includes('TOKEN_LEN='));
  if (tokenResult !== undefined) { const len = Number(/TOKEN_LEN=(\d+)/u.exec(tokenResult)?.[1] ?? '0'); const val = /FY_SESSION_TOKEN=([^\\\s"]*)/u.exec(tokenResult)?.[1] ?? ''; say(`[${mode}] MASKING of the ferret's own token in what the model saw: real length ${len}; shown value length ${val.length}, starts '${val.slice(0, 3)}', ${val.length === len && !val.includes('*') && !/mask|redact|hidden/iu.test(val) ? 'LOOKS UNMASKED' : 'masked/different'}`); }
  rows.push(`${mode}: helper ${childId !== '' ? 'started' : 'NOT started'}, done ${child?.finishedAt !== undefined ? 'ARRIVED' : 'did NOT arrive'}, Allow-once answers ${allowed}, lead heard ${leadWords.length > 0 ? 'yes' : 'no'}`);
}
async function ferretIds(): Promise<string[]> { const l = await call('GET', '/v1/ferrets'); return ((l.json?.ferrets ?? l.json) as { id: string }[] | undefined ?? []).map(f => f.id); }
console.log('\nAGENT ENV RESULT');
for (const r of rows) console.log(`  ${r}`);
await stopDaemon('SIGTERM').catch(() => undefined);
model.stop(true);
process.exit(0);
