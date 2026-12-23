import { readFileSync } from 'node:fs';
/** A made-up company. A message `RUN: <command>` makes it ask for the Bash tool; what the tool answered is written down. */
const text = (c: any): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? (p.content === undefined ? '' : text(p.content))).join('\n') : '';
const stream = (model: string, block: object, delta: object, stop: string) => { const ev = (n: string, d: object) => `event: ${n}\ndata: ${JSON.stringify({ type: n, ...d })}\n\n`; return new Response(ev('message_start', { message: { id: `msg_${crypto.randomUUID().slice(0, 8)}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }) + ev('content_block_start', { index: 0, content_block: block }) + ev('content_block_delta', { index: 0, delta }) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 18 } }) + ev('message_stop', {}), { headers: { 'content-type': 'text/event-stream' } }); };
Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.SPORT ?? 58417), idleTimeout: 120, async fetch(r) {
  const p = new URL(r.url).pathname;
  if (p.endsWith('/v1/models')) return Response.json({ object: 'list', data: [{ id: 'claude-opus-5-5', type: 'model' }] });
  if (p.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
  if (!p.endsWith('/v1/messages')) return new Response('not found', { status: 404 });
  const b = (await r.json()) as any; const cut = b.messages.findLastIndex((m: any) => m.role === 'assistant'); const tail = b.messages.slice(cut + 1); const said = tail.map((m: any) => text(m.content)).join('\n'); const files = [...said.matchAll(/(\/\S+\.md)\b/g)].map(m => { try { return readFileSync(m[1]!, 'utf8'); } catch { return ''; } }).join('\n'); const main = (b.tools ?? []).some((t: any) => t.name === 'Bash');
  console.log('GOT', JSON.stringify({ model: b.model, stream: b.stream, tools: (b.tools ?? []).length, bash: main, tail: tail.map((m: any) => m.role).join(' ') }));
  if (main) { const rules = readFileSync(`${import.meta.dir}/zz-rules.md`, 'utf8').trim(); const sys = text(b.system ?? ''); const msgs = b.messages.map((m: any) => text(m.content)).join('\n'); const all = `${sys}\n${msgs}`; console.log('RULES', JSON.stringify({ start: all.includes('START-ZEBRA-1190'), end: all.includes('END-GIRAFFE-7431'), whole: all.includes(rules), times: all.split('END-GIRAFFE-7431').length - 1, his: all.includes('PROFILE-WORDS-OKAPI') })); }
  if (JSON.stringify(b.messages).includes('You were just compacted') || JSON.stringify(b.system ?? '').includes('You were just compacted')) console.log('SEES Ferretry’s words after a compaction');
  if (main) { const results = tail.flatMap((m: any) => Array.isArray(m.content) ? m.content : []).filter((c: any) => c.type === 'tool_result'); if (results.length > 0) { console.log('RESULT', JSON.stringify({ error: results[0].is_error ?? false, text: text(results[0].content).slice(0, 400) })); return stream(b.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'Done.' }, 'end_turn'); } }
  const ask = main ? /RUN: ([^\n<]+)/.exec(`${said}\n${files}`)?.[1]?.trim() : undefined;
  if (ask !== undefined && b.stream === true) { console.log('ASKS', ask); return stream(b.model, { type: 'tool_use', id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name: 'Bash', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ command: ask, description: 'Run it' }) }, 'tool_use'); }
  if (b.stream === true) return stream(b.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'Fine.' }, 'end_turn');
  return Response.json({ id: 'msg_2', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: 'Fine.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 18 } });
} });
console.log('stand-in ready');
