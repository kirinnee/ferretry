import { describe, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';

import { contentTypeFor, parseReleaseHeaders, releaseHeadersFor } from '../../../src/release/headers.ts';

const headerMap = (headers: readonly (readonly [string, string])[]): Record<string, string> =>
  Object.fromEntries(headers.map(([name, value]) => [name.toLowerCase(), value]));

describe('parseReleaseHeaders', () => {
  it('reads rules, sets and detaches in order, skipping comments, blanks and stray lines', () => {
    // Arrange
    const text = [
      'stray: before any rule',
      '/*',
      '  X-One: 1',
      '  # a comment',
      '',
      '  ! X-Two',
      '  no colon here',
      '  : no name',
      'Not-Indented: ignored',
      '/assets/*',
      '  Cache-Control: immutable',
    ].join('\n');

    // Act
    const actual = parseReleaseHeaders(text);

    // Assert
    should(actual).eql([
      { pattern: '/*', detach: ['X-Two'], set: [['X-One', '1']] },
      { pattern: '/assets/*', detach: [], set: [['Cache-Control', 'immutable']] },
    ]);
  });
});

describe('releaseHeadersFor', () => {
  const rules = parseReleaseHeaders(
    [
      '/*',
      '  Content-Security-Policy: default-src self',
      '  X-Content-Type-Options: nosniff',
      '  Content-Type: text/html',
      '/frame.html',
      '  ! Content-Security-Policy',
      '  Content-Security-Policy: sandbox',
      '/assets/*',
      '  Cache-Control: immutable',
      '  X-Content-Type-Options: again',
      '/users/:id/profile.txt',
      '  X-Profile: yes',
      '/manifest*.webmanifest',
      '  Cache-Control: no-cache',
    ].join('\n'),
  );

  it('applies every matching rule, joining a header set twice', () => {
    should(headerMap(releaseHeadersFor('/assets/app.js', 'assets/app.js', rules))).eql({
      'content-security-policy': 'default-src self',
      'x-content-type-options': 'nosniff, again',
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'immutable',
    });
  });

  it('lets a later rule detach what an earlier rule set', () => {
    should(headerMap(releaseHeadersFor('/frame.html', 'frame.html', rules))['content-security-policy']).equal(
      'sandbox',
    );
  });

  it('matches by the REQUESTED path, and types by the SERVED file', () => {
    // A rewrite: `/app/settings` answered with `app/index.html`.
    const actual = headerMap(releaseHeadersFor('/app/settings', 'app/index.html', rules));
    should(actual['content-type']).equal('text/html; charset=utf-8');
    should(actual['cache-control']).be.undefined();
  });

  it.each([
    ['a placeholder matches one segment', '/users/42/profile.txt', true],
    ['a placeholder never spans segments', '/users/4/2/profile.txt', false],
    ['a splat matches inside a name', '/manifest.app.webmanifest', true],
    ['a dot is literal', '/manifestXwebmanifest', false],
  ])('%s', (_name, pathname, matches) => {
    const actual = headerMap(releaseHeadersFor(pathname, pathname.slice(1), rules));
    should(actual['x-profile'] !== undefined || actual['cache-control'] !== undefined).equal(matches);
  });

  it('never lets a rule choose the content type', () => {
    should(headerMap(releaseHeadersFor('/a.js', 'a.js', rules))['content-type']).equal(
      'text/javascript; charset=utf-8',
    );
  });
});

describe('contentTypeFor', () => {
  it.each([
    ['index.html', 'text/html; charset=utf-8'],
    ['assets/a.css', 'text/css; charset=utf-8'],
    ['release.json', 'application/json'],
    ['manifest.webmanifest', 'application/manifest+json'],
    ['icons/a.png', 'image/png'],
    ['a.svg', 'image/svg+xml'],
    ['a.webp', 'image/webp'],
    ['favicon.ico', 'image/x-icon'],
    ['notes.txt', 'text/plain; charset=utf-8'],
    ['font.woff2', 'font/woff2'],
    ['mystery.bin', 'application/octet-stream'],
    ['no-extension', 'application/octet-stream'],
  ])('types %s as %s', (path, expected) => {
    should(contentTypeFor(path)).equal(expected);
  });
});

describe('the committed public/_headers', () => {
  const committed = async () =>
    parseReleaseHeaders(await readFile(join(import.meta.dir, '../../../public/_headers'), 'utf8'));

  it('gives every page the app policy, and the frame code runs in only its own', async () => {
    // Arrange
    const rules = await committed();

    // Act
    const page = headerMap(releaseHeadersFor('/app/', 'app/index.html', rules));
    const sandbox = headerMap(releaseHeadersFor('/fy-render-html.html', 'fy-render-html.html', rules));

    // Assert
    should(page['content-security-policy']).startWith("default-src 'self'");
    should(page['content-security-policy']).containEql("frame-ancestors 'none'");
    should(page['x-content-type-options']).equal('nosniff');
    should(sandbox['content-security-policy']).equal("frame-ancestors 'self'; sandbox allow-scripts");
  });

  it('lets a picture, a sound and a film come from this app and nowhere else', async () => {
    // Arrange
    const rules = await committed();

    // Act
    const policy = headerMap(releaseHeadersFor('/app/', 'app/index.html', rules))['content-security-policy'] ?? '';
    const sourcesOf = (name: string) =>
      (policy.split(';').find(directive => directive.trim().startsWith(name)) ?? '').trim().split(/\s+/u).slice(1);

    // Assert — an `https:` would make every address a text holds a request this policy permits.
    should(sourcesOf('img-src')).eql(["'self'", 'data:', 'blob:']);
    should(sourcesOf('media-src')).eql(["'self'", 'blob:']);
  });

  it('lets a frame come from this origin and nowhere else', async () => {
    // Arrange
    const rules = await committed();

    // Act
    const policy = headerMap(releaseHeadersFor('/app/', 'app/index.html', rules))['content-security-policy'] ?? '';
    const frameSrc = policy.split(';').filter(directive => directive.trim().startsWith('frame-src'));
    const sources = (frameSrc[0] ?? '').trim().split(/\s+/u).slice(1);

    // Assert — one directive, never a bare scheme or a wildcard.
    should(frameSrc).have.length(1);
    should(sources).eql(["'self'"]);
  });
});
