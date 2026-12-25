/** A made-up model on loopback. It gives a builder one long piece of work, and one more when its conversation is brought back. */
import { appendFileSync } from 'node:fs';
const LOG = process.env.RIG_LOG ?? '/tmp/model.jsonl';
const sse = (event: string, data: object): string => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.argv[2]),
  idleTimeout: 120,
  fetch: async request => {
    const raw = await request.text();
    if (new URL(request.url).pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 1 });
    const body = JSON.parse(raw || '{}');
    const msgs: any[] = body.messages ?? [];
    const main = Array.isArray(body.tools) && body.tools.some((t: any) => t.name === 'Bash');
    const uses = msgs.filter(m => m.role === 'assistant' && Array.isArray(m.content)).flatMap(m => m.content).filter((b: any) => b.type === 'tool_use');
    const file = [...JSON.stringify(msgs).matchAll(/(\/[^\s"'\\]+\/turns\/turn-[0-9]+\.md)/gu)][0]?.[1];
    const worked = uses.filter((b: any) => String(b.input?.command).includes('sleep 500')).length;
    const command = !main || worked > 1 ? undefined
      : worked === 1 ? "echo 'GOES ON in its own conversation'; sleep 500"
      : uses.length === 0 && file !== undefined ? `cat ${file}`
      : file === undefined ? undefined : "echo 'FIRST WORK of this ferret'; sleep 500";
    const note = command ?? 'text';
    if (main) appendFileSync(LOG, `${JSON.stringify({ t: new Date().toISOString(), who: file?.split('/').at(-3) ?? '', main, n: msgs.length, note, last: JSON.stringify(msgs.at(-1)?.content ?? '').slice(0, 500) })}\n`);
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } };
    let text = sse('message_start', { message });
    if (command === undefined) {
      text += sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK.' } });
    } else {
      text += sse('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: 'Bash', input: {} } });
      text += sse('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'do the work', timeout: 600000 }) } });
    }
    text += sse('content_block_stop', { index: 0 }) + sse('message_delta', { delta: { stop_reason: command === undefined ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 40 } }) + sse('message_stop', {});
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  },
});
