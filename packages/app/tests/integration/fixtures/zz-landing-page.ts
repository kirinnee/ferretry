/**
 * SCRATCH (throwaway): the page shown inside the remote browser pane. It is a MADE-UP documentation page for the made-up
 * "Harbor API" (a reserved `.example` address), drawn by the test's own browser to a JPEG and fed to the pane through the
 * machine's real frame protocol. The pane around it (tabs, address bar, controls) is the app's own.
 */
export const DOCS_PAGE_URL = 'https://docs.harbor.example/rate-limits';

export const DOCS_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rate limits · Harbor API docs</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    background: #ffffff;
    color: #1c2733;
    font: 15px/1.6 Georgia, 'Times New Roman', serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 640px; margin: 0 auto; padding: 22px 22px 28px; }
  header { display: flex; align-items: center; gap: 10px; padding-bottom: 16px; border-bottom: 1px solid #e3e8ee; }
  .mark { width: 30px; height: 30px; border-radius: 8px; background: #1f6f8b; display: grid; place-items: center; }
  .mark svg { width: 18px; height: 18px; }
  .wordmark { font: 700 17px/1 'Palatino Linotype', Palatino, Georgia, serif; letter-spacing: 0.01em; }
  .pill { font: 13px/1 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; color: #51606e; border: 1px solid #d5dce4; border-radius: 999px; padding: 4px 9px; }
  header nav { margin-left: auto; font: 13px/1 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; color: #6a7886; display: flex; gap: 14px; }
  h1 { font: 700 34px/1.15 'Palatino Linotype', Palatino, Georgia, serif; letter-spacing: -0.01em; margin: 26px 0 10px; }
  .lead { font-size: 17px; line-height: 1.6; color: #43525f; margin: 0 0 18px; }
  code { font: 14px/1 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; background: #eef2f6; border-radius: 5px; padding: 2px 6px; color: #1c2733; }
  .card { border: 1px solid #dde4ea; border-radius: 12px; padding: 16px 18px; margin: 0 0 14px; background: #fff; }
  .endpoint { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; }
  .verb { font: 700 12px/1 ui-monospace, Menlo, Consolas, monospace; color: #fff; background: #1f6f8b; border-radius: 6px; padding: 6px 9px; letter-spacing: 0.04em; }
  .path { font: 15px/1 ui-monospace, Menlo, Consolas, monospace; background: #eef2f6; border-radius: 6px; padding: 6px 9px; }
  .state { display: inline-flex; align-items: center; gap: 6px; font: 600 14px/1 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; color: #1d7a5a; }
  .state i { width: 8px; height: 8px; border-radius: 50%; background: #2aa97c; }
  .card p { margin: 0; font-size: 16px; }
  h2 { font: 700 20px/1.3 'Palatino Linotype', Palatino, Georgia, serif; margin: 0 0 10px; }
  pre {
    margin: 0; padding: 14px 16px; border-radius: 10px; background: #15212c; color: #e8eef3;
    font: 13.5px/1.65 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .dim { color: #93a4b2; }
  .amber { color: #f0b45a; }
  table { width: 100%; border-collapse: collapse; font: 14.5px/1.5 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; }
  th { text-align: left; color: #6a7886; font-weight: 600; font-size: 12.5px; letter-spacing: 0.03em; text-transform: uppercase; padding: 0 8px 8px 0; }
  td { padding: 8px 8px 8px 0; border-top: 1px solid #e9edf1; vertical-align: top; color: #2c3945; }
  td:first-child { white-space: nowrap; }
  @media (max-width: 420px) {
    .wrap { padding: 16px 14px 20px; }
    h1 { font-size: 27px; margin-top: 20px; }
    .lead { font-size: 15.5px; }
    .card { padding: 13px 13px; }
    .card p { font-size: 14.5px; }
    header nav { display: none; }
    pre { font-size: 12px; padding: 12px; }
  }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <span class="mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 17c2.2 0 2.2-2 4.4-2s2.2 2 4.4 2 2.2-2 4.4-2 2.2 2 4.4 2"></path>
          <path d="M12 14V5"></path>
          <path d="M12 5l6 3.2-6 2.6"></path>
        </svg>
      </span>
      <span class="wordmark">Harbor API</span>
      <span class="pill">docs</span>
      <nav><span>Guides</span><span>Reference</span><span>Changelog</span></nav>
    </header>

    <h1>Rate limits</h1>
    <p class="lead">Each API key has its own bucket. When a bucket is empty the API answers <code>429</code> and tells you how long to wait.</p>

    <section class="card">
      <div class="endpoint">
        <span class="verb">POST</span>
        <span class="path">/orders</span>
        <span class="state"><i></i>limit enabled</span>
      </div>
      <p>60 requests a minute per API key. The bucket refills steadily, so short bursts are fine.</p>
    </section>

    <section class="card">
      <h2>When you go over</h2>
<pre>HTTP/1.1 <span class="amber">429 Too Many Requests</span>
Retry-After: 12
Content-Type: application/json

{ "error": "rate_limited",
  "retryAfterSeconds": 12 }</pre>
    </section>

    <section class="card">
      <h2>Headers on every answer</h2>
      <table>
        <tr><th>Header</th><th>Means</th></tr>
        <tr><td><code>Retry-After</code></td><td>Seconds until this key may send again.</td></tr>
        <tr><td><code>X-RateLimit-Remaining</code></td><td>Requests left in the current minute.</td></tr>
      </table>
    </section>
  </div>
</body>
</html>`;
