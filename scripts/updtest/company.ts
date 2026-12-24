// A made-up company: answers for api.anthropic.com and chatgpt.com INSIDE one private network space. Writes one line per request (never a header value).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const R = process.env.UT_ROOT as string;
const read = (name: string, dflt: string): string => (existsSync(`${R}/${name}`) ? readFileSync(`${R}/${name}`, 'utf8').trim() : dflt);
Bun.serve({
  port: 443,
  tls: { cert: Bun.file(`${R}/company-cert.pem`), key: Bun.file(`${R}/company-key.pem`) },
  fetch(req) {
    const url = new URL(req.url);
    const mode = read('company.mode', 'ok');
    const [five, seven, cx] = read('company.num', '42:11:37').split(':').map(Number);
    const resetMin = Number(read('company.reset', '180'));
    appendFileSync(`${R}/company.log`, `${new Date().toISOString()} ${req.method} ${url.pathname} authorization=${req.headers.has('authorization') ? 'yes' : 'no'} host=${url.hostname} mode=${mode}\n`);
    if (mode === '401' && (url.pathname === '/api/oauth/usage' || url.pathname === '/backend-api/wham/usage')) return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } });
    if (req.method === 'GET' && url.pathname === '/api/oauth/usage')
      return Response.json({ five_hour: { utilization: five, resets_at: new Date(Date.now() + resetMin * 60_000).toISOString() }, seven_day: { utilization: seven, resets_at: new Date(Date.now() + 5 * 86_400_000).toISOString() } });
    if (req.method === 'GET' && url.pathname === '/backend-api/wham/usage') return Response.json({ rate_limit: { primary_window: { used_percent: cx, limit_window_seconds: 18000 } } });
    return new Response('not found', { status: 404 });
  },
});
console.log('company ready on 443');
