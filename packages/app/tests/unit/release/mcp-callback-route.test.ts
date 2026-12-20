import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReleaseRewrites, releasePathForRequest } from '../../../src/release/manifest.ts';

/** The page every MCP sign-in provider sends the browser back to; MCP's contract owns the path (`MCP_OAUTH_CALLBACK_PATH`). */
const CALLBACK_PATH = '/oauth/mcp-callback';
const publicDir = join(import.meta.dir, '../../../public');
const redirects = readFileSync(join(publicDir, '_redirects'), 'utf8');

/**
 * THE PER-ISSUER SEGMENT MUST SURVIVE A COLD LOAD. Each authorization server has its own path under the base
 * (docs/mcp-oauth.md, the mix-up defence), and the daemon accepts the code only at exactly that path. Cloudflare Pages
 * answers a `200` rewrite to `/oauth/mcp-callback.html` with its pretty-URL `308 → /oauth/mcp-callback?…`: the
 * segment was gone, every sign-in on a browser the worker did not control was refused ("That address is not the one
 * this sign-in is waiting for"), measured on the hosted PWA 2026-12-20. The one spelling Pages serves as a rewrite with
 * the path intact is a directory (`pages-rewrites.test.ts`, the `/app/` rule), measured under `wrangler pages dev`.
 */
describe('how the MCP callback page is served', () => {
  it('is a 200 rewrite to the DIRECTORY /oauth/mcp-callback/, never to a .html file Pages redirects', () => {
    const lines = redirects.trim().split('\n');
    expect(lines.indexOf(`${CALLBACK_PATH}/* ${CALLBACK_PATH}/ 200`)).toBe(lines.length - 2);
    expect(
      parseReleaseRewrites(redirects).filter(rule => rule.to.endsWith('.html') && rule.to !== '/index.html'),
    ).toEqual([]);
    expect(existsSync(join(publicDir, 'oauth/mcp-callback/index.html'))).toBe(true);
    expect(existsSync(join(publicDir, 'oauth/mcp-callback.html'))).toBe(false);
  });

  it('is what the service worker answers every provider’s callback path with, before the landing fallback', () => {
    const rewrites = parseReleaseRewrites(redirects);
    const files = { 'oauth/mcp-callback/index.html': 'h', 'oauth/mcp-callback.js': 'j', 'index.html': 'i' };
    expect(
      releasePathForRequest({ pathname: `${CALLBACK_PATH}/0123456789abcdef`, navigate: true }, files, rewrites),
    ).toBe('oauth/mcp-callback/index.html');
    expect(releasePathForRequest({ pathname: `${CALLBACK_PATH}/`, navigate: true }, files, rewrites)).toBe(
      'oauth/mcp-callback/index.html',
    );
    expect(releasePathForRequest({ pathname: `${CALLBACK_PATH}.js`, navigate: false }, files, rewrites)).toBe(
      'oauth/mcp-callback.js',
    );
  });
});
