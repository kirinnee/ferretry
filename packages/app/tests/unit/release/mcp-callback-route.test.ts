import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

/**
 * THE TRANSITION: A WORKER FROM BEFORE THE DIRECTORY MOVE MEETS THE NEW FILE LIST. A service worker that still
 * controls an open tab keeps the rewrite rules it was compiled with, yet the keeper installs the new manifest
 * independently of worker activation, so for a while OLD rules run against the NEW file list. Those rules answered
 * the callback with `oauth/mcp-callback.html`; were that file gone the lookup fell through to the landing page and a
 * valid callback never reached the tab. The page therefore stays at the legacy path too, byte for byte, until no
 * worker with the old rules can be left (delete the copy then, together with this block).
 */
describe('the callback page across a signed-release upgrade', () => {
  /** `_redirects` as it was before the directory move (commit 72f8ca6d72^), which is what an old worker compiled. */
  const oldRedirects = redirects.replace(
    `${CALLBACK_PATH}/* ${CALLBACK_PATH}/ 200`,
    `${CALLBACK_PATH}/* ${CALLBACK_PATH}.html 200`,
  );
  const page = readFileSync(join(publicDir, 'oauth/mcp-callback/index.html'));
  /** The file list the signed manifest lists for these pages: whatever `public/` really holds, plus the landing page. */
  const listedUnder = (dir: string): string[] =>
    readdirSync(join(publicDir, dir), { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? listedUnder(join(dir, entry.name)) : [join(dir, entry.name)],
    );
  const newFileList: Record<string, string> = Object.fromEntries(
    ['index.html', ...listedUnder('oauth')].map(path => [path, 'listed']),
  );
  const issuerPath = `${CALLBACK_PATH}/0123456789abcdef`;

  it('keeps a byte-identical copy at the legacy path next to the directory page', () => {
    expect(oldRedirects).toContain(`${CALLBACK_PATH}/* ${CALLBACK_PATH}.html 200`);
    expect(existsSync(join(publicDir, 'oauth/mcp-callback.html'))).toBe(true);
    expect(readFileSync(join(publicDir, 'oauth/mcp-callback.html')).equals(page)).toBe(true);
  });

  it('the OLD compiled rules run against the NEW file list reach the callback page, not the landing page', () => {
    const oldRules = parseReleaseRewrites(oldRedirects);
    expect(releasePathForRequest({ pathname: issuerPath, navigate: true }, newFileList, oldRules)).toBe(
      'oauth/mcp-callback.html',
    );
  });

  it('the NEW compiled rules run against the same file list reach the directory page', () => {
    const rules = parseReleaseRewrites(redirects);
    expect(releasePathForRequest({ pathname: issuerPath, navigate: true }, newFileList, rules)).toBe(
      'oauth/mcp-callback/index.html',
    );
  });
});
