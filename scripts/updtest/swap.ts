/**
 * swap.ts <oldTree> <newTree> — the owner's situation tonight: runtimes (and ferrets) made by the OLD build, the daemon then swapped to NEW on the SAME
 * folder, nothing edited. Real Claude Code 2.1.353 at a made-up /v1/messages server that writes down 'model' of every request (never a key).
 * Per preset (deepseek, zai-glm, minimax, openrouter): login made with `fy login add <preset>` (only the address changed, NO model), Test pressed,
 * then OLD: a start ('hi-A'). Daemon swapped to NEW. Then, per preset: a NEW START ('hi-B'), a RESUME of the OLD ferret (stop, resume, a message), and a
 * HELPER (a ferret asks its own Bash tool to run `fy new`, so the daemon sees a real lead -> helper start).
 */
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, envFor, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const PRESETS: Record<string, string> = { deepseek: 'DEEPSEEK_API_KEY', 'zai-glm': 'ZAI_API_KEY', minimax: 'MINIMAX_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
const HAND: Record<string, string> = { deepseek: 'deepseek-v4-pro', 'zai-glm': 'glm-5.4', minimax: 'MiniMax-M3.1', openrouter: '~anthropic/claude-haiku-latest' };
const REPLY = 'SYNTHETIC-REPLY-SWAP';

let helperAt = 0;
let currentRuntime = '';
let helperFy = '';
let helperLeadId = '';
const leadsBefore: Record<string, string> = {};
interface Seen { at: number; model: string; marks: string[]; big: boolean }
const seen: Seen[] = [];
let helperCommand = '';
const MARKS = ['hi-C', 'hi-A', 'hi-B', 'again-A', 'again-R', 'RUN-HELPER', 'helper-hi'];
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') { const ids = (process.env.UT_MODELS ?? '').split(',').filter(x => x !== ''); return Response.json({ data: ids.map(id => ({ id, type: 'model', display_name: id })), has_more: false }); }
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: unknown[] }; } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: unknown[] };
    // the LAST user text decides which step a request belongs to (a request carries the whole conversation)
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => (m as { role?: string }).role === 'user') ?? '');
    const marks = MARKS.filter(m => lastUser.includes(m));
    if (lastUser.includes('tool_result')) marks.push('tool-result');
    seen.push({ at: Date.now(), model: String(body.model ?? '(none)'), marks, big: text.length > 1500 });
    const hasToolResult = lastUser.includes('tool_result');
    if (hasToolResult) console.log('TOOL RESULT the lead got: ' + lastUser.replace(/\\n/g, ' ').slice(0, 1800));
    const wantsHelper = text.includes('RUN-HELPER') && !hasToolResult && marks.includes('RUN-HELPER');
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (wantsHelper) {
      const command0 = `echo "WHEN $(date +%T)"; echo "FY_HOME=$FY_HOME"; if [ -n "\${FY_URL:-}" ]; then echo "FY_URL=$FY_URL"; else echo FY_URL=not-set; fi; if [ -n "\${FY_SESSION_TOKEN:-}" ]; then echo FY_SESSION_TOKEN=set; else echo FY_SESSION_TOKEN=not-set; fi; echo "FY_PORT=\${FY_PORT:-not-set}"; echo "COMMAND_V_FY=$(command -v fy || echo none)"; echo "DAEMON_PORT_OF_THIS_RIG=${process.env.UT_PORT ?? '?'}"; echo '-- 1. FY_URL FIRST:'; FY_URL=http://127.0.0.1:${process.env.UT_PORT ?? '?'} ${helperFy} new --mode auto --runtime ${currentRuntime} --name helperU-${currentRuntime} 'helper-hi'; echo "FY_NEW_URL_EXIT=$?"; echo "WHEN $(date +%T)"; echo '-- terminal slots (this ferret):'; FY_URL=http://127.0.0.1:${process.env.UT_PORT ?? '?'} ${helperFy} terminal slots; echo "TERMINAL_EXIT=$?"; echo '-- agenda items (this lead):'; FY_URL=http://127.0.0.1:${process.env.UT_PORT ?? '?'} ${helperFy} agenda ls --session ${helperLeadId}; echo "AGENDA_EXIT=$?"; ${process.env.UT_NOPLAIN === '1' ? '' : `PF=/tmp/ut-plain-$(date +%s%N).txt; ( timeout 85 ${helperFy} new --mode auto --runtime ${currentRuntime} --name helperP-${currentRuntime} 'helper-hi-plain' > $PF 2>&1; echo "PLAIN_EXIT=$?" >> $PF ) & sleep 60; echo '-- 2. PLAIN fy new (default address, token set), words after 60 s:'; cat $PF;`} echo "WHEN $(date +%T)"`;
      const outFile = join(process.env.UT_ROOT ?? '/tmp', `helper-${helperLeadId.slice(0, 12)}-${Date.now()}.txt`);
      const command = `{ ${command0} ; } > ${outFile} 2>&1; echo "full output in ${outFile}"; head -c 700 ${outFile}`;
      helperCommand = command;
      helperAt = Date.now();
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Bash', input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'start a helper' }) } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }],
      );
    } else {
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      );
    }
    ev.push(['message_stop', { type: 'message_stop' }]);
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${server.port}`);

prepWorld();
const envDump = join(process.env.UT_ROOT ?? '/tmp', 'launch-env.txt');
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh
{
  echo "== launch ferret=\${FY_SESSION_ID:-?} at=$(date +%s%3N) args=$(echo "$*" | grep -o -- '--model[= ][^ ]*' | head -1)"
  env | sort | grep -E '^(ANTHROPIC_(MODEL|SMALL_FAST_MODEL|DEFAULT_[A-Z_]*|BASE_URL)|CLAUDE_CODE_SUBAGENT_MODEL)=' | sed -E 's/^(ANTHROPIC_(AUTH_TOKEN|API_KEY))=.*/\\1=<hidden>/'
} >> ${JSON.stringify(envDump)}
exec ${ccBin} "$@"
`);
chmodSync(join(BIN, 'claude'), 0o755);
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cbNew, 'fy'), join(BIN, 'fy'));

const launchVars = (ferretId: string): string => {
  try {
    const text = readFileSync(envDump, 'utf8');
    const blocks = text.split('== launch ').filter(b => b.includes(`ferret=${ferretId}`));
    const last = blocks[blocks.length - 1];
    return last === undefined ? '(no launch recorded)' : last.split('\n').slice(1).filter(l => l !== '').join(' ') || '(no model variable)';
  } catch { return '(no dump)'; }
};
const tally = (from: number, marks: string[], onlyBig?: boolean): string => {
  const m = new Map<string, number>();
  for (const s of seen) if (s.at >= from && (marks.length === 0 || marks.some(k => s.marks.includes(k)))) m.set(s.model + (s.big ? '' : ' (small job)'), (m.get(s.model + (s.big ? '' : ' (small job)')) ?? 0) + 1);
  void onlyBig;
  return [...m].map(([k, n]) => `${k} x${n}`).join(', ') || 'NO REQUEST';
};
const window = (from: number, to: number, skip: string[] = []): string => {
  const m = new Map<string, number>();
  for (const x of seen) if (x.at >= from && x.at <= to && !x.marks.some(k => skip.includes(k))) { const k = x.model + (x.big ? '' : ' (small job)'); m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m].map(([k, n]) => `${k} x${n}`).join(', ') || 'NO REQUEST';
};
const waitFor = async (pred: () => boolean, ms = 60_000): Promise<boolean> => { const t = Date.now() + ms; while (Date.now() < t) { if (pred()) return true; await sleep(300); } return pred(); };

process.env.UT_CBIN = cbOld;
const upOld = await startDaemon('swap-old', OLD);
if (!upOld.ready) { say(`OLD DAEMON DID NOT START: ${upOld.log}`); process.exit(2); }
if (process.env.UT_WORKON === '1') {
  const w = fy(OLD, ['plugin', 'on', 'board', '--no-restart']);
  console.log(`[Work ON before] plugin on board -> ${w.code}: ${(w.out + w.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  await stopDaemon('SIGTERM');
  const up2 = await startDaemon('swap-old2', OLD);
  console.log(`[Work ON before] daemon restarted ready=${up2.ready}; board status: ${(() => { const b = fy(OLD, ['board', 'status']); return b.out + b.err; })().replace(/\s+/g, ' ').slice(0, 160)}`);
}
const ferretsA: Record<string, string> = {};
const rows: Record<string, Record<string, string>> = {};
const t0 = Date.now();
const ONLY = (process.env.UT_PRESETS ?? '').split(',').filter(x => x !== '');
for (const k of Object.keys(PRESETS)) if (ONLY.length > 0 && !ONLY.includes(k)) delete PRESETS[k];
for (const [preset, secret] of Object.entries(PRESETS)) {
  rows[preset] = {};
  fy(OLD, ['secret', 'set', secret], `sk-made-up-${crypto.randomUUID()}`);
  const id = `l-${preset}`;
  const r = fy(OLD, ['login', 'add', preset, '--id', id, '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
  const t = fy(OLD, ['login', 'test', id]);
  const rts = ((await call('GET', '/v1/runtimes')).json?.runtimes ?? []) as { name: string; credential: { id: string }; profile?: string }[];
  const rt = rts.find(x => x.credential.id === id);
  rows[preset].runtime = `${rt?.name ?? '(none)'} on profile ${rt?.profile ?? '?'}`;
  console.log(`[OLD ${OLD}] ${preset}: login add -> ${r.code}${r.code === 0 ? '' : ' ' + (r.out + r.err).slice(0, 200)}; test -> ${t.code}; runtime ${rows[preset].runtime}`);
  const at = Date.now();
  const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rt?.name ?? id, mode: 'auto', prompt: 'hi-A' });
  ferretsA[preset] = String(s.json?.id ?? '');
  await waitFor(() => seen.some(x => x.at >= at), 40_000);
  await sleep(5000);
  if (process.env.UT_LEADBEFORE === '1') {
    const lb = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rt?.name ?? id, mode: 'auto', prompt: 'hi-L' });
    leadsBefore[preset] = String(lb.json?.id ?? '');
    await sleep(9000);
    const ag = fy(OLD, ['agenda', 'add', '--session', leadsBefore[preset] as string, '-k', 'yesno', '--title', 'Round item from before the swap', '--premise', 'Kept over the update?', '--context', 'Raised by the rig before the daemon swap', 'Kept over the update?']);
    console.log(`[lead from before] ${preset}: lead ${lb.status} id ${leadsBefore[preset]}; agenda add -> ${ag.code}: ${(ag.out + ag.err).replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  if (process.env.UT_HELPERBA === '1') {
    helperFy = join(cbOld, 'fy'); currentRuntime = rt?.name ?? id; helperAt = 0;
    const hb = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: currentRuntime, mode: 'auto', prompt: 'hi-L' });
    await sleep(9000);
    fy(OLD, ['send', String(hb.json?.id ?? ''), 'RUN-HELPER please']);
    console.log(`[helper BEFORE swap, OLD fy ${helperFy}] ${preset}: lead start ${hb.status}`);
    await waitFor(() => helperAt > 0, 40_000);
    await sleep(Number(process.env.UT_HELPERWAIT ?? 16000));
    const st = await call('GET', `/v1/ferrets/${String(hb.json?.id ?? '')}`);
    console.log(`[helper BEFORE swap] ${preset}: lead state now: ${JSON.stringify({ state: st.json?.state, status: st.json?.status, phase: st.json?.phase }).slice(0, 200)}`);
  }
  rows[preset].oldStart = `${s.status} asked: ${window(at, Date.now())} | launch variables: ${launchVars(ferretsA[preset] as string)}`;
}
console.log('\n--- stopping the OLD daemon and starting the NEW one on the same folder (nothing edited) ---');
const stopped = await stopDaemon('SIGTERM');
console.log(`old daemon stopped: ${stopped.exited} in ${stopped.ms} ms`);
process.env.UT_CBIN = cbNew;
const upNew = await startDaemon('swap-new', NEW);
if (!upNew.ready) { say(`NEW DAEMON DID NOT START: ${upNew.log}`); console.log('NEW DAEMON DID NOT START'); process.exit(2); }
const rts2 = ((await call('GET', '/v1/runtimes')).json?.runtimes ?? []) as { name: string; credential: { id: string }; profile?: string; launch?: { available: boolean; reason?: string } }[];
for (const preset of Object.keys(PRESETS)) {
  const rt = rts2.find(x => x.credential.id === `l-${preset}`);
  rows[preset].runtimeAfter = `${rt?.name ?? '(none)'} on profile ${rt?.profile ?? '?'}, startable ${rt?.launch?.available}${rt?.launch?.reason ? ` (${rt.launch.reason.slice(0, 150)})` : ''}`;
  const name = rt?.name ?? `l-${preset}`;
  // 1. a NEW START
  let at = Date.now();
  const b = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: name, mode: 'auto', prompt: 'hi-B' });
  await waitFor(() => seen.some(x => x.at >= at), 40_000);
  await sleep(5000);
  rows[preset].newStart = `${b.status}${b.status >= 300 ? ' ' + b.text.slice(0, 160) : ''} asked: ${window(at, Date.now())} | launch variables: ${launchVars(String(b.json?.id ?? ''))}`;
  // 2. a RESUME of the ferret the OLD build started: stop it, resume it, send a message
  const a = ferretsA[preset] as string;
  at = Date.now();
  const stop = await call('POST', `/v1/ferrets/${a}/stop`, {});
  await sleep(2500);
  const resume = await call('POST', `/v1/ferrets/${a}/resume`, {});
  await sleep(6000);
  const send = fy(NEW, ['send', a, 'again-A']);
  await waitFor(() => seen.some(x => x.at >= at && x.marks.includes('again-A')), 40_000);
  await sleep(2500);
  rows[preset].resume = `stop ${stop.status}, resume ${resume.status}${resume.status >= 300 ? ' ' + resume.text.slice(0, 160) : ''}, send ${send.code}: asked since the resume: ${tally(at + 2500, [])} | launch variables: ${launchVars(a)}`;
  // 2b. Restart CLI of the same ferret, then a message
  at = Date.now();
  const rs = await call('POST', '/v1/restarts', { scope: 'ids', ids: [a], when: 'now' });
  await sleep(8000);
  const send2 = fy(NEW, ['send', a, 'again-R']);
  await waitFor(() => seen.some(x => x.at >= at && x.marks.includes('again-R')), 40_000);
  await sleep(2500);
  rows[preset].restart = `restart ${rs.status}${rs.status >= 300 ? ' ' + rs.text.slice(0, 160) : ''}, send ${send2.code}: asked: ${tally(at + 8000, ['again-R'])} | launch variables: ${launchVars(a)}`;
  // 3. a HELPER: the ferret runs `fy new` itself
  at = Date.now();
  helperAt = 0;
  currentRuntime = name;
  helperFy = join(cbNew, 'fy');
  const first = process.env.UT_HELPERMODE === 'first';
  console.log(`[helper ${preset}] mode=${first ? 'FIRST TURN (the start prompt asks for it)' : 'LATER MESSAGE (after the first turn ended)'}; daemon address ${process.env.FY_URL ?? '(rig has no FY_URL)'} port ${process.env.UT_PORT ?? '?'}; now ${new Date().toISOString().slice(11, 19)}Z`);
  const reuse = leadsBefore[preset];
  const h = reuse !== undefined && reuse !== '' ? { status: 'reused (lead from before the swap)', json: { id: reuse } } : await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: name, mode: 'auto', prompt: first ? 'RUN-HELPER please' : 'hi-L' });
  if (reuse === undefined || reuse === '') await sleep(first ? 3000 : 9000);
  const leadId = String(h.json?.id ?? '');
  helperLeadId = leadId;
  const leadFrom = Date.now();
  const hs = first ? { code: -1 } : fy(NEW, ['send', leadId, 'RUN-HELPER please']);
  await waitFor(() => helperAt > 0, 40_000);
  await sleep(Number(process.env.UT_HELPERWAIT ?? 12000));
  { const st = await call('GET', `/v1/ferrets/${leadId}`); console.log(`[helper AFTER swap] ${preset}: lead state now: ${JSON.stringify({ state: st.json?.state, status: st.json?.status, phase: st.json?.phase }).slice(0, 200)}`); }
  const helperReq = seen.filter(x => helperAt > 0 && x.at > helperAt && !x.marks.includes('tool-result'));
  const hm = new Map<string, number>();
  for (const x of helperReq) { const k = x.model + (x.big ? '' : ' (small job)'); hm.set(k, (hm.get(k) ?? 0) + 1); }
  rows[preset].helper = `lead start ${h.status}, send ${hs.code}; lead's own requests ${window(leadFrom, Date.now(), ['tool-result'])}; tool asked for: ${helperAt > 0 ? 'fy new' : 'NOT ASKED'}; the helper's own requests: ${[...hm].map(([k, n]) => `${k} x${n}`).join(', ') || 'NO REQUEST'}`;
  // 4. a start with a model chosen by hand: that choice must win
  at = Date.now();
  const chosen = HAND[preset] as string;
  const c = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: name, mode: 'auto', prompt: 'hi-C', model: chosen });
  await waitFor(() => seen.some(x => x.at >= at), 40_000);
  await sleep(5000);
  rows[preset].hand = `chose ${chosen}: HTTP ${c.status}${c.status >= 300 ? ' ' + c.text.slice(0, 160) : ''} asked: ${window(at, Date.now())} | launch variables: ${launchVars(String(c.json?.id ?? ''))}`;
  console.log(`[NEW ${NEW}] ${preset} done`);
}
console.log(`\nSWAP TABLE (old ${OLD} -> new ${NEW}; real Claude Code 2.1.353, made-up server, no model chosen by the person, every login Tested):`);
for (const [preset, r] of Object.entries(rows)) {
  console.log(`\n## ${preset}\n  runtime made by OLD: ${r.runtime}\n  runtime after swap: ${r.runtimeAfter}\n  OLD start (hi-A):  ${r.oldStart}\n  NEW start (hi-B):  ${r.newStart}\n  RESUME (old ferret, then a message): ${r.resume}\n  RESTART CLI (same ferret, then a message): ${r.restart}\n  HELPER: ${r.helper}\n  HAND-CHOSEN: ${r.hand}`);
}
console.log(`\nhelper command the made-up model asked the ferret's Bash tool to run: ${helperCommand || '(never asked)'}`);
console.log(`elapsed ${Math.round((Date.now() - t0) / 1000)} s`);
await stopDaemon('SIGTERM');
server.stop(true);
process.exit(0);
