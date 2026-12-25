// A MADE-UP Jev (System One look-alike) for tests. Answers the Warden's yes/no judge request.
// Run:  JEV_MODE=stuck|working|unsure|silent|error500|slow  JEV_PORT=7795 JEV_LOG=/path/calls.jsonl [JEV_TLS_CERT=cert.pem JEV_TLS_KEY=key.pem] bun jev-standin.ts
// The daemon only accepts an https endpoint: use the cert pair, set decisionApi.endpoint to https://localhost:<port>/v1/systemone,
// and start the daemon with NODE_EXTRA_CA_CERTS=cert.pem. Mode can be changed live by writing the word into JEV_MODE_FILE.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const PORT = Number(process.env.JEV_PORT ?? 7795);
const LOG = process.env.JEV_LOG ?? '/tmp/jev-calls.jsonl';
const MODE_FILE = process.env.JEV_MODE_FILE;
const mode = (): string => (MODE_FILE && existsSync(MODE_FILE) ? readFileSync(MODE_FILE, 'utf8').trim() : (process.env.JEV_MODE ?? 'stuck'));
// yes/no per question id, by mode. "stuck": not progressing, nothing it waits on. "working": progressing / reasonable wait.
const ANSWERS: Record<string, Record<string, 'yes' | 'no'>> = {
  stuck: { finished_on_purpose: 'no', doing_new_things: 'no', waiting_on_real: 'no', wait_reasonable: 'no' },
  working: { finished_on_purpose: 'no', doing_new_things: 'yes', waiting_on_real: 'yes', wait_reasonable: 'yes' },
};
const tls = process.env.JEV_TLS_CERT && process.env.JEV_TLS_KEY ? { cert: Bun.file(process.env.JEV_TLS_CERT), key: Bun.file(process.env.JEV_TLS_KEY) } : undefined;
Bun.serve({
  port: PORT,
  ...(tls ? { tls } : {}),
  async fetch(req) {
    const m = mode();
    const text = await req.text();
    let body: { model?: string; questions?: Record<string, unknown>; state?: unknown } = {};
    try { body = JSON.parse(text); } catch { /* keep empty */ }
    const ids = Object.keys(body.questions ?? {});
    appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), mode: m, method: req.method, path: new URL(req.url).pathname, auth: req.headers.has('authorization') || req.headers.has('x-api-key') ? 'header-present' : 'none', questionIds: ids, bytes: text.length }) + '\n');
    if (m === 'silent') await new Promise(r => setTimeout(r, 60_000));
    if (m === 'slow') await new Promise(r => setTimeout(r, 8_000));
    if (m === 'error500') return new Response('{"error":"made-up server error"}', { status: 500, headers: { 'content-type': 'application/json' } });
    const answers: Record<string, unknown> = {};
    for (const id of ids) {
      if (id === 'nudge_message') { answers[id] = { choice: 'none', probabilities: { none: 0.99 }, confidence: 0.99 }; continue; }
      if (id === 'triage') { answers[id] = { choice: 'unsure', probabilities: { unsure: 0.9 }, confidence: 0.9 }; continue; }
      const yn = m === 'unsure' ? 'yes' : (ANSWERS[m]?.[id] ?? 'no');
      const conf = m === 'unsure' ? 0.4 : 0.95;
      answers[id] = { choice: yn, probabilities: { [yn]: conf, [yn === 'yes' ? 'no' : 'yes']: 1 - conf }, confidence: conf };
    }
    return Response.json({ model: body.model ?? 'jev-latest', answers, usage: { input_tokens: 100 } });
  },
});
console.log(`made-up Jev on ${tls ? 'https' : 'http'}://localhost:${PORT} mode=${mode()} log=${LOG}`);
