// ONE real run: a recording forwarder on 127.0.0.1. Codex posts its refresh here; this posts the SAME request to OpenAI's real token
// address and records status, headers (never a token), body and the request's shape, so the refusal can be replayed word for word.
const REAL = 'https://auth.openai.com/oauth/token';
const rec = process.env.REC ?? '/tmp/refusal-record.jsonl';
let n = 0;
Bun.serve({
  port: 18599,
  hostname: '127.0.0.1',
  async fetch(req) {
    n += 1;
    const body = await req.text();
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => { if (!/^(host|content-length|connection|accept-encoding)$/i.test(k)) headers[k] = v; });
    let res: Response;
    try {
      res = await fetch(REAL, { method: req.method, headers, body });
    } catch (e) {
      await Bun.write(rec, `${await Bun.file(rec).text().catch(() => '')}${JSON.stringify({ n, error: String(e) })}\n`);
      return new Response('forward failed', { status: 502 });
    }
    const text = await res.text();
    const rh: Record<string, string> = {};
    res.headers.forEach((v, k) => { if (!/^(set-cookie|authorization)$/i.test(k)) rh[k] = v; });
    const line = JSON.stringify({
      n, at: new Date().toISOString(),
      request: { method: req.method, path: new URL(req.url).pathname, contentType: req.headers.get('content-type'), bodyKeys: body.includes('=') ? body.split('&').map(p => p.split('=')[0]) : Object.keys((() => { try { return JSON.parse(body); } catch { return {}; } })()) },
      response: { status: res.status, statusText: res.statusText, headers: rh, body: text.replace(/eyJ[A-Za-z0-9_.-]+/g, '<jwt>').slice(0, 2000) },
    });
    await Bun.write(rec, `${await Bun.file(rec).text().catch(() => '')}${line}\n`);
    const out = new Headers();
    for (const [k, v] of Object.entries(rh)) if (!/^(content-encoding|transfer-encoding|content-length)$/i.test(k)) out.set(k, v);
    return new Response(text, { status: res.status, headers: out });
  },
});
setInterval(() => {}, 1_000);
