// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/webfetch.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, test } from 'bun:test';
import { convertHtmlToMarkdown, decodeEntities, extractTextFromHtml } from '../../../agent/tools/html.ts';
import { cleanupRigs, makeRig } from './support.ts';

afterEach(cleanupRigs);

const reply = (body: string | Uint8Array, headers: Record<string, string> = {}, status = 200) =>
  (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(_url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(body as BodyInit, { status, headers });
  }) as unknown as typeof fetch;
const seen: Array<{ url: string; headers: Record<string, string> }> = [];

describe('html → markdown', () => {
  test('headings, paragraphs, emphasis, links, code, lists', () => {
    const md = convertHtmlToMarkdown(
      '<html><head><title>T</title><style>p{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello <strong>bold</strong> and <em>it</em> <a href="https://x.dev/a">link</a> <code>x()</code></p><ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul><ol><li>a</li><li>b</li></ol><hr><pre>code  here\nline2</pre></body></html>',
    );
    expect(md).toContain('# Title');
    expect(md).toContain('Hello **bold** and *it* [link](https://x.dev/a) `x()`');
    expect(md).toContain('-   one\n-   two\n    -   nested');
    expect(md).toContain('1.  a\n2.  b');
    expect(md).toContain('---');
    expect(md).toContain('```\ncode  here\nline2\n```');
    expect(md).not.toContain('alert');
    expect(md).not.toContain('p{}');
  });

  test('images, entities and a blockquote', () => {
    const md = convertHtmlToMarkdown(
      '<p>a &amp; b &lt;c&gt; &#65; &nbsp;</p><img src="/i.png" alt="pic"><blockquote><p>quoted</p></blockquote>',
    );
    expect(md).toContain('a & b <c> A');
    expect(md).toContain('![pic](/i.png)');
    expect(md).toContain('> quoted');
  });

  test('malformed html does not throw', () => {
    expect(() => convertHtmlToMarkdown('<div><p>unclosed <b>bold <a href=x>link')).not.toThrow();
    expect(() => extractTextFromHtml('<<<>>> & <script')).not.toThrow();
  });
});

describe('html → text', () => {
  test('drops script/style/noscript/iframe, keeps text, separates blocks', () => {
    const text = extractTextFromHtml(
      '<body><style>x{}</style><script>var a=1</script><p>one</p><p>two</p><noscript>no</noscript><iframe>f</iframe>three &amp; four</body>',
    );
    expect(text).toBe('one\ntwo\nthree & four');
  });

  test('entities', () => {
    expect(decodeEntities('&lt;&gt;&amp;&quot;&#x41;&unknown;')).toBe('<>&"A&unknown;');
  });
});

describe('webfetch', () => {
  test('markdown (default) converts html; the Accept header asks for markdown first', async () => {
    seen.length = 0;
    const rig = makeRig({ fetch: reply('<h1>Hi</h1><p>there</p>', { 'content-type': 'text/html; charset=utf-8' }) });
    const out = await rig.call('webfetch', { url: 'https://example.com/a' });
    expect(out).toEqual({ ok: true, text: '# Hi\n\nthere' });
    expect(seen[0]?.headers.Accept).toStartWith('text/markdown;q=1.0');
  });

  test('text and html formats; non-html passes through', async () => {
    const html = reply('<p>a <b>b</b></p>', { 'content-type': 'text/html' });
    expect((await makeRig({ fetch: html }).call('webfetch', { url: 'https://e.com', format: 'text' })).text).toBe(
      'a b',
    );
    expect((await makeRig({ fetch: html }).call('webfetch', { url: 'https://e.com', format: 'html' })).text).toBe(
      '<p>a <b>b</b></p>',
    );
    expect(
      (
        await makeRig({ fetch: reply('{"a":1}', { 'content-type': 'application/json' }) }).call('webfetch', {
          url: 'https://e.com',
        })
      ).text,
    ).toBe('{"a":1}');
  });

  test('only http(s) URLs; bad status; bad format', async () => {
    const rig = makeRig({ fetch: reply('nope', {}, 404) });
    expect((await rig.call('webfetch', { url: 'file:///etc/passwd' })).text).toBe(
      'URL must start with http:// or https://',
    );
    expect((await rig.call('webfetch', { url: 'ftp://x' })).ok).toBe(false);
    expect((await rig.call('webfetch', { url: 'https://e.com' })).text).toBe('Request failed with status code: 404');
    expect((await rig.call('webfetch', { url: 'https://e.com', format: 'pdf' })).text).toContain('invalid arguments');
  });

  test('over 5 MB is refused, by header and by streaming', async () => {
    const big = makeRig({
      fetch: reply('x', { 'content-length': String(6 * 1024 * 1024), 'content-type': 'text/plain' }),
    });
    expect((await big.call('webfetch', { url: 'https://e.com' })).text).toBe('Response too large (exceeds 5MB limit)');
    const streamed = makeRig({ fetch: reply(new Uint8Array(5 * 1024 * 1024 + 10), { 'content-type': 'text/plain' }) });
    expect((await streamed.call('webfetch', { url: 'https://e.com' })).text).toBe(
      'Response too large (exceeds 5MB limit)',
    );
  });

  test('a Cloudflare challenge is retried once with an honest user agent', async () => {
    let calls = 0;
    const uas: string[] = [];
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls++;
      uas.push(((init?.headers ?? {}) as Record<string, string>)['User-Agent'] as string);
      return calls === 1
        ? new Response('blocked', { status: 403, headers: { 'cf-mitigated': 'challenge' } })
        : new Response('ok', { headers: { 'content-type': 'text/plain' } });
    }) as unknown as typeof fetch;
    const out = await makeRig({ fetch: fetchFn }).call('webfetch', { url: 'https://e.com' });
    expect(out.text).toBe('ok');
    expect(uas[1]).toBe('ferretry');
  });

  test('a hung server ends at the timeout', async () => {
    const hang = ((_u: string | URL | Request, init?: RequestInit) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      )) as unknown as typeof fetch;
    const out = await makeRig({ fetch: hang }).call('webfetch', { url: 'https://e.com', timeout: 0.2 });
    expect(out.text).toBe('Request timed out');
  });

  test('an image is described, not dumped', async () => {
    const out = await makeRig({ fetch: reply(new Uint8Array([1, 2, 3]), { 'content-type': 'image/png' }) }).call(
      'webfetch',
      { url: 'https://e.com/i.png' },
    );
    expect(out.text).toContain('Image fetched (image/png, 3 bytes)');
  });
});
