/**
 * queue.ts <tree> <tree> — a QUEUE OVER A RESTART (PRs 4485, 4486). The machine is made busy by CPU hogs of this script's own
 * (2 per core, ended by their own handles), a real Claude Code lead asks for TWO helpers by its own Bash tool (`fy new` ×2, address given as FY_URL),
 * both wait in the start line; then the daemon is stopped (SIGTERM) and started again on the SAME build and folder.
 * Printed: what each helper's state was before the restart, after it, when (seconds after the restart) each one started or ended,
 * and whether the lead's model server was told 'started after waiting'.
 */
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.argv[2] ?? '';
const cb = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const PORT = process.env.UT_PORT ?? '?';
const REPLY = 'SYNTHETIC-REPLY-QUEUE';
const WAIT_MS = Number(process.env.UT_QWAIT ?? '540000');
interface Seen { at: number; marks: string[]; text: string }
const seen: Seen[] = [];
let askedAt = 0;
const MARKS = ['hi-L', 'RUN-HELPER', 'helper-q1', 'helper-q2', 'started after waiting', 'tool_result'];
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: unknown[] }; } catch { return {} as { stream?: boolean; model?: string; messages?: unknown[] }; } })();
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => (m as { role?: string }).role === 'user') ?? '');
    const marks = MARKS.filter(m => lastUser.includes(m));
    seen.push({ at: Date.now(), marks, text: lastUser.length > 400 ? '' : lastUser });
    if (lastUser.includes('tool_result')) console.log(`[lead tool result] ${lastUser.replace(/\\n/g, ' ').replace(/"cache_control":\{[^}]*\}/g, '').slice(0, 900)}`);
    if (marks.includes('started after waiting')) console.log(`[lead heard] +${Math.round((Date.now() - restartAt) / 1000)} s after the restart: ${lastUser.replace(/\\n/g, ' ').slice(0, 300)}`);
    const wants = lastUser.includes('RUN-HELPER') && !lastUser.includes('tool_result') && askedAt === 0 && body.stream === true;
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (wants) {
      askedAt = Date.now();
      const one = (n: string) => `FY_URL=http://127.0.0.1:${PORT} ${join(cb, 'fy')} new --mode auto --runtime l-deepseek --name ${n} 'helper-${n}'; echo "NEW_${n}_EXIT=$?"`;
      const command = `${one('q1')}; ${one('q2')}; echo QUEUED_TWO`;
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Bash', input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'start two helpers' }) } }],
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
let restartAt = Date.now();

prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cb, 'fy'), join(BIN, 'fy'));

process.env.UT_CBIN = cb;
const up = await startDaemon('queue-1', TREE);
if (!up.ready) { console.log('DAEMON DID NOT START'); process.exit(2); }
fy(TREE, ['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`);
const la = fy(TREE, ['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
const lt = fy(TREE, ['login', 'test', 'l-deepseek']);
const rts = ((await call('GET', '/v1/runtimes')).json?.runtimes ?? []) as { name: string; credential: { id: string } }[];
const rt = rts.find(x => x.credential.id === 'l-deepseek');
console.log(`login add -> ${la.code}; test -> ${lt.code}; runtime ${rt?.name ?? '(none)'}`);
const lead = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rt?.name ?? 'l-deepseek', mode: 'auto', prompt: 'hi-L' });
const leadId = String(lead.json?.id ?? '');
console.log(`lead start ${lead.status} id ${leadId}`);
await sleep(10_000);

// busy machine: two hogs per core, each its own child process of this script
const nproc = Number(Bun.spawnSync(['nproc']).stdout.toString().trim() || '4');
const hogs = Array.from({ length: nproc * 4 }, () => Bun.spawn(['sh', '-c', 'while :; do :; done'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }));
console.log(`${hogs.length} CPU hogs started; load: ${(await Bun.file('/proc/loadavg').text()).trim()}; cpu pressure: ${(await Bun.file('/proc/pressure/cpu').text()).trim().split('\n')[0]}`);
const endHogs = () => { for (const h of hogs) { try { h.kill(); } catch { /* gone */ } } };
process.on('exit', endHogs);
await sleep(25_000);
console.log(`cpu pressure after 25 s: ${(await Bun.file('/proc/pressure/cpu').text()).trim().split('\n')[0]}`);

const ask = fy(TREE, ['send', leadId, 'RUN-HELPER please']);
console.log(`asked the lead for two helpers: send ${ask.code}`);
const t0 = Date.now();
const order: Record<string, string> = {};
const list = async (): Promise<Record<string, { id: string; state: string; raw: string }>> => {
  const r = await call('GET', '/v1/ferrets');
  const out: Record<string, { id: string; state: string; raw: string }> = {};
  const kids = ((r.json?.ferrets ?? r.json ?? []) as Record<string, unknown>[]).filter(f => String(f.id ?? '') !== leadId && Object.entries(f).some(([k, v]) => /parent|lead/i.test(k) && v === leadId));
  for (const f of kids) {
    const id = String(f.id ?? '');
    if (!(id in order)) order[id] = `h${Object.keys(order).length + 1}`;
    out[order[id] as string] = { id, state: String(f.state ?? f.status ?? '?'), raw: JSON.stringify(f).slice(0, 600) };
  }
  return out;
};
const stamp = () => `+${Math.round((Date.now() - t0) / 1000)} s`;
let before: Record<string, { id: string; state: string; raw: string }> = {};
for (let i = 0; i < 60; i++) { before = await list(); if (before.h1 !== undefined && before.h2 !== undefined) break; await sleep(2000); }
console.log(`${stamp()} before the restart: h1=${before.h1?.state ?? '(none)'} h2=${before.h2?.state ?? '(none)'}`);
console.log(`h1 raw: ${before.h1?.raw ?? ''}`);
console.log(`h2 raw: ${before.h2?.raw ?? ''}`);
console.log(`fy daemon status (start line words): ${(fy(TREE, ['daemon', 'status']).out + '').split('\n').filter(l => /start line|waiting/i.test(l)).join(' | ').slice(0, 300)}`);
await sleep(4000);

console.log('\n--- restart: SIGTERM, then the same build on the same folder ---');
const st = await stopDaemon('SIGTERM');
console.log(`old daemon stopped: ${st.exited} in ${st.ms} ms`);
const up2 = await startDaemon('queue-2', TREE);
restartAt = Date.now();
console.log(`daemon ready again: ${up2.ready} (${up2.ms} ms)`);
const timeline: string[] = [];
const last: Record<string, string> = {};
const startedAt: Record<string, number> = {};
const endAt = Date.now() + WAIT_MS;
while (Date.now() < endAt) {
  const now = await list().catch(() => ({}) as Record<string, { id: string; state: string; raw: string }>);
  for (const n of ['h1', 'h2']) {
    const s = now[n]?.state ?? '(none)';
    if (last[n] !== s) { last[n] = s; timeline.push(`+${Math.round((Date.now() - restartAt) / 1000)} s ${n}: ${s}`); console.log(`[after restart] +${Math.round((Date.now() - restartAt) / 1000)} s ${n}: ${s}  ${now[n]?.raw.slice(0, 260) ?? ''}`); if (/working|idle|running/i.test(s) && startedAt[n] === undefined) startedAt[n] = Date.now(); }
  }
  if (['h1', 'h2'].every(n => /working|idle|stopped|failed|ended|done/i.test(last[n] ?? ''))) { await sleep(8000); break; }
  await sleep(3000);
}
endHogs();
const gap = startedAt.h1 !== undefined && startedAt.h2 !== undefined ? Math.round(Math.abs(startedAt.h2 - startedAt.h1) / 1000) : -1;
console.log(`\nQUEUE RESULT on ${TREE}: h1 ${last.h1 ?? '(none)'}, h2 ${last.h2 ?? '(none)'}; h1 started +${startedAt.h1 === undefined ? 'never' : Math.round((startedAt.h1 - restartAt) / 1000) + ' s'} after the restart, h2 +${startedAt.h2 === undefined ? 'never' : Math.round((startedAt.h2 - restartAt) / 1000) + ' s'}; gap between the two starts ${gap < 0 ? 'n/a' : gap + ' s'}`);
console.log(`lead heard 'started after waiting': ${seen.filter(s => s.marks.includes('started after waiting')).length} message(s)`);
console.log(`timeline: ${timeline.join(' | ')}`);
console.log(`daemon log lines about the line: ${(await Bun.$`grep -a -i "start line\|start-queue\|queued\|cpu-only\|exception" ${up2.log}`.nothrow().text()).split('\n').slice(0, 12).join(' || ').slice(0, 1200)}`);
await stopDaemon('SIGTERM');
server.stop(true);
process.exit(0);
