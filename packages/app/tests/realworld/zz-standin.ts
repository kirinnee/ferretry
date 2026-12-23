/** A made-up company that speaks DeepSeek's three addresses. The KEY says how it behaves. */
const log: string[] = [];
const modeOf = (r: Request) => (r.headers.get('authorization')?.replace(/^Bearer /, '') ?? r.headers.get('x-api-key') ?? '').replace(/^sk-standin-/, '');
const err = (status: number, type: string, message: string) => Response.json({ type: 'error', error: { type, message } }, { status });
const WORDS = 'Hello! I am here and this folder is empty. What should we work on first?';
const say = (model: string, slow: boolean) => new Response(new ReadableStream({ async start(c) {
  const e = new TextEncoder(); const ev = (n: string, d: object) => c.enqueue(e.encode(`event: ${n}\ndata: ${JSON.stringify({ type: n, ...d })}\n\n`));
  ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  for (const w of WORDS.match(/\S+\s*/g)!) { await Bun.sleep(slow ? 1500 : 60); ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: w } }); }
  ev('content_block_stop', { index: 0 }); ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 18 } }); ev('message_stop', {}); c.close();
} }), { headers: { 'content-type': 'text/event-stream' } });
Bun.serve({ hostname: '127.0.0.1', port: 58417, idleTimeout: 120, async fetch(r) {
  const p = new URL(r.url).pathname; const m = modeOf(r); console.log(new Date().toISOString().slice(11, 19), r.method, p, m);
  const good = ['ok', 'poor', 'busy', 'slow'].includes(m);
  if (!good) return err(401, 'authentication_error', 'Authentication Fails, Your api key is invalid');
  if (p === '/models' || p === '/anthropic/v1/models') return Response.json({ object: 'list', data: [{ id: 'deepseek-flash', object: 'model', owned_by: 'deepseek' }, { id: 'deepseek-pro', object: 'model', owned_by: 'deepseek' }] });
  if (p === '/user/balance') return Response.json({ is_available: m !== 'poor', balance_infos: [{ currency: 'USD', total_balance: m === 'poor' ? '0.00' : '12.40', granted_balance: '0.00', topped_up_balance: m === 'poor' ? '0.00' : '12.40' }] });
  if (p.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
  if (p.endsWith('/v1/messages')) {
    if (m === 'poor') return err(402, 'insufficient_balance', 'Insufficient Balance');
    if (m === 'busy') return err(429, 'rate_limit_error', 'Rate limit reached');
    const b = (await r.json()) as { model: string; stream?: boolean }; console.log('   model', b.model);
    if (b.stream === true) return say(b.model, m === 'slow');
    return Response.json({ id: 'msg_2', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: WORDS }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 18 } });
  }
  return new Response('not found', { status: 404 });
} });
console.log('stand-in ready');
