/**
 * chosen.ts <tree> x — a preset login, a start with a CHOSEN model, two ways: `fy new --model M` and POST /v1/ferrets with the model field (the way the app sends it).
 * Real Claude Code 2.1.353 at a made-up /v1/messages server that writes down 'model' of EVERY request (never a key), main turn and small jobs separately.
 */
import { chmodSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const tree = process.argv[2] ?? '';
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const CASES: [string, string, string][] = [['deepseek', 'DEEPSEEK_API_KEY', 'deepseek-flash[1m]'], ['zai-glm', 'ZAI_API_KEY', 'glm-5.3'], ['openrouter', 'OPENROUTER_API_KEY', '~anthropic/claude-sonnet-latest[1m]']];
const REPLY = 'SYNTHETIC-REPLY-CHOSEN';
interface Seen { at: number; model: string; tools: boolean; len: number }
const seen: Seen[] = [];
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; tools?: unknown[] }; } catch { return {}; } })() as { stream?: boolean; model?: string; tools?: unknown[] };
    // the MAIN turn carries the tool list and the whole prompt; a small job (title, quota probe) is short and carries no tools
    seen.push({ at: Date.now(), model: String(body.model ?? '(none)'), tools: (body.tools?.length ?? 0) > 0, len: text.length });
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
const up = await startDaemon('chosen', tree);
if (!up.ready) { say(`DAEMON DID NOT START: ${up.log}`); process.exit(2); }
const describe = (from: number): { main: string; small: string } => {
  const main = new Map<string, number>(); const small = new Map<string, number>();
  for (const s of seen) if (s.at >= from) { const m = s.tools ? main : small; m.set(s.model, (m.get(s.model) ?? 0) + 1); }
  const f = (m: Map<string, number>): string => [...m].map(([k, n]) => `${k} x${n}`).join(', ') || 'none';
  return { main: f(main), small: f(small) };
};
console.log(`CHOSEN MODEL on tree ${tree} (real Claude Code 2.1.353, made-up server; main = requests that carry the tool list, small = the rest)`);
for (const [preset, secret, model] of CASES) {
  fy(tree, ['secret', 'set', secret], `sk-made-up-${crypto.randomUUID()}`);
  const id = `l-${preset}`;
  const r = fy(tree, ['login', 'add', preset, '--id', id, '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
  const t = fy(tree, ['login', 'test', id]);
  const rts = ((await call('GET', '/v1/runtimes')).json?.runtimes ?? []) as { name: string; credential: { id: string }; profile?: string }[];
  const rt = rts.find(x => x.credential.id === id);
  console.log(`\n## ${preset}: login add -> ${r.code}, test -> ${t.code}, runtime ${rt?.name} on profile ${rt?.profile}; chosen model ${model}`);
  // 1. the app's way: POST /v1/ferrets with the model field
  let at = Date.now();
  const post = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rt?.name, mode: 'auto', prompt: 'hi', model });
  await sleep(9000);
  let d = describe(at);
  console.log(`  POST /v1/ferrets {model}: HTTP ${post.status}${post.status >= 300 ? ' ' + post.text.slice(0, 200) : ''}; MAIN asked: ${d.main}; SMALL jobs asked: ${d.small}`);
  // 2. fy new --model
  at = Date.now();
  const nw = fy(tree, ['new', '--mode', 'auto', '--runtime', rt?.name ?? id, '--model', model, 'hi']);
  await sleep(9000);
  d = describe(at);
  console.log(`  fy new --model: exit ${nw.code}${nw.code !== 0 ? ' ' + (nw.out + nw.err).replace(/\s+/g, ' ').slice(0, 200) : ''}; MAIN asked: ${d.main}; SMALL jobs asked: ${d.small}`);
}
console.log(`\nALL REQUESTS: ${seen.length}`);
await stopDaemon('SIGTERM');
server.stop(true);
process.exit(0);
