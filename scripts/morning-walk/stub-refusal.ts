// A made-up token host on 127.0.0.1 that answers every refresh with the recorded refusal (HTTP 401, invalid_grant).
const hits: string[] = [];
Bun.serve({
  port: 18599,
  hostname: '127.0.0.1',
  async fetch(req) {
    const body = await req.text();
    hits.push(`${new Date().toISOString()} ${req.method} ${new URL(req.url).pathname} ${body.slice(0, 60).replace(/refresh_token=[^&"]*/g, 'refresh_token=<x>')}`);
    if (process.env.STUB_HITS) await Bun.write(process.env.STUB_HITS, hits.join('\n'));
    return new Response(JSON.stringify({ error: { message: 'Your refresh token has expired. Please log out and sign in again.', type: 'invalid_request_error', param: null, code: 'refresh_token_expired' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  },
});
setInterval(() => {}, 1_000);
