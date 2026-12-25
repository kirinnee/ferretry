// A made-up token host on 127.0.0.1 that replays, word for word, the refusal OpenAI's token endpoint really gave
// to a made-up refresh token (recorded 2026-12-25 5:12 AM PST, run wmreal1): HTTP 401, code token_expired.
const hits: string[] = [];
const BODY = '{\n  "error": {\n    "message": "Could not validate your token. Please try signing in again.",\n    "type": "invalid_request_error",\n    "param": null,\n    "code": "token_expired"\n  }\n}';
Bun.serve({
  port: 18599,
  hostname: '127.0.0.1',
  async fetch(req) {
    const body = await req.text();
    hits.push(`${new Date().toISOString()} ${req.method} ${new URL(req.url).pathname} ${body.slice(0, 60).replace(/refresh_token=[^&"]*/g, 'refresh_token=<x>')}`);
    if (process.env.STUB_HITS) await Bun.write(process.env.STUB_HITS, hits.join('\n'));
    return new Response(BODY, {
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' },
    });
  },
});
setInterval(() => {}, 1_000);
