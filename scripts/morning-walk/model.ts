/** Loopback stand-in for the model API (made up; no network, no login). Logs every request; answers "RUN: <cmd>" with one Bash tool call, anything else "Noted.". Usage: bun model.ts <port> */
import { appendFileSync } from 'node:fs';
const port = Number(process.argv[2] ?? 7481);
const LOG = process.env.MW_MODEL_LOG ?? '/tmp/model.jsonl';
type Block = { text: string } | { tool: string; input: unknown };
const sse = (event: string, data: object): string => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
const flat = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : ((c as any[]) ?? [])
        .map(b => (b.type === 'text' ? b.text : b.type === 'tool_result' ? '[tool_result]' : b.type === 'tool_use' ? '[tool_use ' + JSON.stringify(b.input).slice(0, 200) + ']' : ''))
        .join('\n');
Bun.serve({
  hostname: '127.0.0.1',
  port,
  idleTimeout: 120,
  fetch: async request => {
    const raw = await request.text();
    if (new URL(request.url).pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 1 });
    const body = JSON.parse(raw || '{}');
    const msgs: any[] = body.messages ?? [];
    const main = Array.isArray(body.tools) && body.tools.some((t: any) => t.name === 'Bash');
    const users = msgs.filter(m => m.role === 'user').map(m => flat(m.content));
    const at = raw.indexOf('context was cleared'); const at2 = raw.indexOf('just compacted');
    appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), main, n: msgs.length, users, rawCleared: (raw.match(/Your context was cleared/gu) ?? []).length, rawCompacted: (raw.match(/You were just compacted/gu) ?? []).length, page: at >= 0 ? raw.slice(Math.max(0, at - 80), at + 1800) : at2 >= 0 ? raw.slice(Math.max(0, at2 - 80), at2 + 1800) : '' }) + '\n');
    const last = [...msgs].reverse().find(m => m.role === 'user');
    const hasResult = last !== undefined && typeof last.content !== 'string' && last.content.some((b: any) => b.type === 'tool_result');
    const words = last === undefined ? '' : flat(last.content);
    const run = /RUN: (.+)/u.exec(words)?.[1];
    const blocks: Block[] = !main ? [{ text: 'OK' }] : hasResult ? [{ text: 'Done.' }] : run !== undefined ? [{ tool: 'Bash', input: { command: run, description: 'run it' } }] : [{ text: 'Noted.' }];
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } };
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(c) {
        const put = (e: string, d: object): void => c.enqueue(enc.encode(sse(e, d)));
        put('message_start', { message });
        let tool = false;
        for (const [index, b] of blocks.entries()) {
          if ('text' in b) {
            put('content_block_start', { index, content_block: { type: 'text', text: '' } });
            put('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
          } else {
            tool = true;
            put('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${index}`, name: b.tool, input: {} } });
            put('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
          }
          put('content_block_stop', { index });
        }
        put('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 40 } });
        put('message_stop', {});
        c.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  },
});
console.log(`model on ${port}`);
