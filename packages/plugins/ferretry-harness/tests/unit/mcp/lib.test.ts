import { describe, it } from 'bun:test';
import should from 'should';
import { readResult, toolResult } from '../../../agent/mcp/lib/app-call.ts';
import { qualifiedName } from '../../../agent/mcp/lib/naming.ts';
import { renderResult } from '../../../agent/mcp/lib/render.ts';
import { appDocument } from '../../../agent/mcp/lib/resource.ts';
import { appCsp, isAppMime, prefersBorder, toolUi } from '../../../agent/mcp/lib/ui-meta.ts';

const id = (text: string): string => text;
const URI = 'ui://x/app.html';
const MIME = 'text/html;profile=mcp-app';

describe('qualifiedName', () => {
  it('joins server and tool, replaces characters a provider rejects, and stays within 64', () => {
    should(qualifiedName('files', 'read', new Set())).equal('files__read');
    should(qualifiedName('my server', 'get.time', new Set())).equal('my_server__get_time');
    const long = qualifiedName('s'.repeat(40), 't'.repeat(40), new Set());
    should(long.length).equal(64);
    should(long).match(/^[A-Za-z0-9_-]+$/u);
    should(qualifiedName('s'.repeat(40), 't'.repeat(41), new Set())).not.equal(long);
  });
  it('never hands out a name that is taken', () => {
    const taken = new Set(['a__b', 'a__b_2']);
    should(qualifiedName('a', 'b', taken)).equal('a__b_3');
    should(qualifiedName('a b', 'b', new Set(['a_b__b']))).equal('a_b__b_2');
  });
});

describe('toolUi', () => {
  it('defaults to both audiences with no resource', () => {
    should(toolUi(undefined)).eql({ visibility: { model: true, app: true } });
    should(toolUi({ ui: {} })).eql({ visibility: { model: true, app: true } });
  });
  it('reads visibility and resourceUri, with the deprecated flat key as fallback', () => {
    should(toolUi({ ui: { resourceUri: URI, visibility: ['app'] } })).eql({
      resourceUri: URI,
      visibility: { model: false, app: true },
    });
    should(toolUi({ ui: { visibility: ['model'] } }).visibility).eql({ model: true, app: false });
    should(toolUi({ 'ui/resourceUri': URI }).resourceUri).equal(URI);
    should(toolUi({ ui: { resourceUri: URI }, 'ui/resourceUri': 'ui://other' }).resourceUri).equal(URI);
  });
  it('fails closed on a malformed visibility, and ignores a resourceUri that is not ui://', () => {
    for (const bad of ['app', 7, null, {}, true])
      should(toolUi({ ui: { visibility: bad } }).visibility).eql({ model: false, app: false });
    should(toolUi({ ui: { visibility: [] } }).visibility).eql({ model: false, app: false });
    should(toolUi({ ui: { visibility: ['nobody', 'model'] } }).visibility).eql({ model: true, app: false });
    for (const bad of ['https://x/app', 'ui:/x', 7, `ui://x/${'a'.repeat(2100)}`, 'ui://x/\u0000'])
      should(toolUi({ ui: { resourceUri: bad } }).resourceUri).be.undefined();
  });
});

describe('appCsp and friends', () => {
  it('keeps clean domains and unions the resource and the tool', () => {
    const resource = { ui: { csp: { connectDomains: ['https://a.example'], resourceDomains: [] } } };
    const tool = { ui: { csp: { connectDomains: ['https://b.example'], resourceDomains: ['https://*.cdn.example'] } } };
    should(appCsp(resource, tool)).eql({
      connectDomains: ['https://a.example', 'https://b.example'],
      resourceDomains: ['https://*.cdn.example'],
    });
    should(appCsp({ ui: {} }, undefined, { ui: { csp: {} } })).be.undefined();
  });
  it('treats a csp it cannot read exactly as "wants network", never as strict', () => {
    const wants = { connectDomains: ['*'] };
    should(appCsp({ ui: { csp: { connectDomains: ['https://a.example', 'x; script-src *'] } } })).eql(wants);
    should(appCsp({ ui: { csp: { resourceDomains: ["'unsafe-eval'"] } } })).eql(wants);
    should(appCsp({ ui: { csp: { connectDomains: [3] } } })).eql(wants);
    should(appCsp({ ui: { csp: { connectDomains: 'https://a.example' } } })).eql(wants);
    should(appCsp({ ui: { csp: { connectDomains: null } } })).eql(wants);
    should(appCsp({ ui: { csp: 'nope' } })).eql(wants);
    should(appCsp({ ui: {} }, { ui: { csp: 'nope' } })).eql(wants);
  });
  it('caps the union of tool and resource domains at the runner\'s 64: over the cap is "wants network"', () => {
    const list = (from: number, count: number): string[] =>
      Array.from({ length: count }, (_, index) => `https://d${from + index}.example`);
    should(appCsp({ ui: { csp: { connectDomains: list(0, 64) } } })).eql({ connectDomains: list(0, 64) });
    should(
      appCsp({ ui: { csp: { connectDomains: list(0, 40) } } }, { ui: { csp: { connectDomains: list(40, 24) } } }),
    ).eql({
      connectDomains: list(0, 64),
    });
    const over = appCsp(
      { ui: { csp: { connectDomains: list(0, 40) } } },
      { ui: { csp: { connectDomains: list(40, 25) } } },
    );
    should(over).eql({ connectDomains: ['*'] });
    should(appCsp({ ui: { csp: { resourceDomains: list(0, 65) } } })).eql({ connectDomains: ['*'] });
  });
  it('reads prefersBorder only when boolean, and compares the MIME without case or spaces', () => {
    should(prefersBorder({ ui: { prefersBorder: false } })).equal(false);
    should(prefersBorder({ ui: { prefersBorder: 'yes' } })).be.undefined();
    should(isAppMime('Text/HTML; profile=mcp-app')).be.true();
    for (const bad of ['text/html', 'text/html;profile=other', undefined, 3]) should(isAppMime(bad)).be.false();
  });
});

describe('appDocument', () => {
  it('takes text or base64 of the exact resource and MIME', () => {
    const html = '<p>é</p>';
    const fromText = appDocument({ contents: [{ uri: URI, mimeType: MIME, text: html, _meta: { a: 1 } }] }, URI, 100);
    should(fromText.ok && new TextDecoder().decode(fromText.value.html)).equal(html);
    const fromBlob = appDocument(
      { contents: [{ uri: URI, mimeType: MIME, blob: Buffer.from(html).toString('base64') }] },
      URI,
      100,
    );
    should(fromBlob.ok && new TextDecoder().decode(fromBlob.value.html)).equal(html);
  });
  it('refuses a wrong URI, wrong MIME, missing body, bad base64 and oversize (checked before decoding)', () => {
    const reasons = (result: unknown, max = 10) => {
      const r = appDocument(result, URI, max);
      return r.ok ? 'ok' : r.error;
    };
    should(reasons(undefined)).containEql('no contents');
    should(reasons({ contents: [{ uri: 'ui://other', mimeType: MIME, text: 'x' }] })).containEql('did not return');
    should(reasons({ contents: [{ uri: URI, mimeType: 'text/html', text: 'x' }] })).containEql(
      'text/html;profile=mcp-app',
    );
    should(reasons({ contents: [{ uri: URI, mimeType: MIME }] })).containEql('neither text');
    should(reasons({ contents: [{ uri: URI, mimeType: MIME, blob: '!!!!' }] })).containEql('base64');
    should(reasons({ contents: [{ uri: URI, mimeType: MIME, text: 'x'.repeat(11) }] })).containEql('2 MiB');
    should(reasons({ contents: [{ uri: URI, mimeType: MIME, blob: Buffer.alloc(11).toString('base64') }] })).containEql(
      '2 MiB',
    );
    should(reasons({ contents: [{ uri: URI, mimeType: MIME, blob: Buffer.alloc(10).toString('base64') }] })).equal(
      'ok',
    );
  });
});

describe('renderResult', () => {
  it('joins text, marks binary blocks without their data, and falls back to structured content', () => {
    const r = renderResult(
      {
        content: [
          { type: 'text', text: 'a' },
          { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          { type: 'resource_link', name: 'n', uri: 'u' },
        ],
      },
      id,
      1000,
    );
    should(r).eql({ text: 'a\n[image: image/png, 3 bytes, not shown]\n[resource link n: u]', isError: false });
    should(renderResult({ content: [], structuredContent: { k: 1 } }, id, 1000).text).equal('{"k":1}');
    should(renderResult({ isError: true, content: [{ type: 'text', text: 'bad' }] }, id, 1000).isError).be.true();
  });
  it('shows an embedded resource as its text or a marker, audio by size, and anything else as unsupported', () => {
    const r = renderResult(
      {
        content: [
          { type: 'resource', resource: { uri: 'file:///a', text: 'inline' } },
          { type: 'resource', resource: { uri: 'file:///b', mimeType: 'image/png', blob: 'AAAA' } },
          { type: 'resource' },
          { type: 'audio', data: 'AAAA' },
          { type: 'mystery' },
          'not an object',
        ],
      },
      id,
      1000,
    );
    should(r.text.split('\n')).eql([
      'inline',
      '[resource file:///b: image/png, not shown]',
      '[resource : unknown type, not shown]',
      '[audio: unknown type, 3 bytes, not shown]',
      '[unsupported content block]',
      '[unsupported content block]',
    ]);
    should(renderResult(undefined, id, 10)).eql({ text: '', isError: false });
  });
  it('masks before it cuts', () => {
    const mask = (text: string) => text.split('SECRETVALUE').join('[s]');
    const r = renderResult(
      { content: [{ type: 'text', text: `${'x'.repeat(9)}SECRETVALUE${'y'.repeat(20)}` }] },
      mask,
      12,
    );
    should(r.text).startWith('xxxxxxxxx[s]').and.containEql('output cut');
    should(r.text).not.containEql('SECRET');
  });
});

describe('toolResult and readResult', () => {
  const MAX = 10 * 1024 * 1024;
  it('keeps only content, structuredContent and isError, masked, but leaves binary payload alone', () => {
    const mask = (text: string) => text.replace('SECRET', '[s]');
    const out = toolResult(
      {
        content: [
          { type: 'text', text: 'SECRET' },
          { type: 'image', data: 'SECRETAAAA', mimeType: 'image/png' },
        ],
        structuredContent: { t: ['SECRET'] },
        isError: true,
        _meta: { leak: 1 },
        extra: 1,
      },
      mask,
      MAX,
    );
    should(out).eql({
      ok: true,
      value: {
        content: [
          { type: 'text', text: '[s]' },
          { type: 'image', data: 'SECRETAAAA', mimeType: 'image/png' },
        ],
        structuredContent: { t: ['[s]'] },
        isError: true,
      },
    });
  });
  it('refuses a result over the cap and accepts one just under it', () => {
    const textOf = (n: number) => ({ content: [{ type: 'text', text: 'x'.repeat(n) }] });
    const overhead = Buffer.byteLength(JSON.stringify({ content: [{ type: 'text', text: '' }] }));
    should(toolResult(textOf(MAX - overhead), id, MAX).ok).be.true();
    const over = toolResult(textOf(MAX - overhead + 1), id, MAX);
    should(over.ok).be.false();
    should(!over.ok && over.error).containEql('more than 10 MB');
  });
  it('passes numbers, booleans and null through masking unchanged', () => {
    const out = toolResult({ content: [], structuredContent: { n: 1, b: true, z: null } }, id, MAX);
    should(out).eql({ ok: true, value: { content: [], structuredContent: { n: 1, b: true, z: null } } });
  });
  it('answers an empty shape for a result with no content', () => {
    should(toolResult(undefined, id, MAX)).eql({ ok: true, value: { content: [] } });
  });
});

describe('readResult', () => {
  it('keeps uri, MIME type and body only, masks text, leaves blobs alone, and drops items without a uri', () => {
    const mask = (text: string) => text.replace('SECRET', '[s]');
    const out = readResult(
      {
        contents: [
          { uri: 'ui://x', mimeType: 'text/plain', text: 'SECRET', _meta: { a: 1 } },
          { uri: 'ui://y', blob: 'SECRETAA==' },
          { text: 'no uri' },
        ],
        extra: 1,
      },
      mask,
      1000,
    );
    should(out).eql({
      ok: true,
      value: {
        contents: [
          { uri: 'ui://x', mimeType: 'text/plain', text: '[s]' },
          { uri: 'ui://y', blob: 'SECRETAA==' },
        ],
      },
    });
  });
  it('refuses a result over the cap', () => {
    should(readResult({ contents: [{ uri: 'ui://x', text: 'x'.repeat(100) }] }, id, 50).ok).be.false();
  });
});
