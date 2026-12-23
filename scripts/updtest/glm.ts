/**
 * glm.ts <oldTree> <newTree> — the GLM runtime's model list and slot values: made by OLD (login zai-glm), after the swap to NEW, and a SECOND zai-glm login made on NEW.
 * Prints for each: the runtime entry the daemon lists (models with availability), `fy runtimes`, and the launch variables a started ferret really gets.
 */
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }]];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up server on 127.0.0.1:${server.port}`);
prepWorld();
const envDump = join(process.env.UT_ROOT ?? '/tmp', 'launch-env.txt');
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\n{\n  echo "== launch ferret=\${FY_SESSION_ID:-?}"\n  env | sort | grep -E '^(ANTHROPIC_(MODEL|SMALL_FAST_MODEL|DEFAULT_[A-Z_]*)|CLAUDE_CODE_SUBAGENT_MODEL)='\n} >> ${JSON.stringify(envDump)}\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 900);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
const launchVars = (id: string): string => { try { const b = readFileSync(envDump, 'utf8').split('== launch ').filter(x => x.includes(`ferret=${id}`)); const l = b[b.length - 1]; return l === undefined ? '(no launch recorded)' : l.split('\n').slice(1).filter(x => x !== '').join(' '); } catch { return '(no dump)'; } };
const dump = async (label: string, tree: string, loginId: string): Promise<void> => {
  const rts = (await call('GET', '/v1/runtimes')).json as { runtimes?: Record<string, unknown>[] } | undefined;
  const mine = (rts?.runtimes ?? []).filter(r => JSON.stringify(r).includes(loginId));
  console.log(`\n== ${label}: daemon's runtime entries on login ${loginId}: ${mine.length}`);
  for (const r of mine) { const j = JSON.stringify(r); const models = (r as { models?: unknown }).models; console.log(`  entry keys: ${Object.keys(r).join(',')}`); const ch = ((models as { choices?: { id: string; available: boolean }[] } | undefined)?.choices ?? []).map(c => `${c.id}:${c.available}`).join(' '); console.log(`  models (id:available): ${ch}`); console.log(`  raw (first 900): ${j.slice(0, 900)}`); }
  console.log(`  fy runtimes: ${show(fy(tree, ['runtimes']))}`);
  const name = ((mine[0] as { name?: string } | undefined)?.name) ?? loginId;
  const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: name, mode: 'auto', prompt: 'hi' });
  await sleep(9000);
  console.log(`  a start on it: HTTP ${s.status} ${s.status >= 300 ? s.text.slice(0, 200) : ''}; launch variables: ${launchVars(String(s.json?.id ?? ''))}`);
};
const addLogin = (tree: string, id: string): void => { console.log(`secret -> ${fy(tree, ['secret', 'set', 'ZAI_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`); const la = fy(tree, ['login', 'add', 'zai-glm', '--id', id, '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]); console.log(`login add ${id} -> ${la.code}: ${show(la).slice(0, 200)}`); };
useBuild(cbOld);
if (!(await startDaemon('glm-old', OLD)).ready) { console.log('OLD DID NOT START'); process.exit(2); }
addLogin(OLD, 'l-zai-glm');
await dump('MADE BY OLD (73293c8341), before the swap', OLD, 'l-zai-glm');
await stopDaemon('SIGTERM');
useBuild(cbNew);
if (!(await startDaemon('glm-new', NEW)).ready) { console.log('NEW DID NOT START'); process.exit(2); }
await dump('SAME RUNTIME after the swap to the head', NEW, 'l-zai-glm');
addLogin(NEW, 'l-zai-glm2');
await dump('A SECOND GLM login made NEW on the head', NEW, 'l-zai-glm2');
server.stop(true);
await stopDaemon('SIGTERM');
process.exit(0);
