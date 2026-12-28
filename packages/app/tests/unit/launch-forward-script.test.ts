/**
 * `public/launch-forward.js`: a link tapped with the installed app open on its FRONT PAGE (`/`, the start_url) is handed
 * to the page in `launchQueue` and must be opened. Like `arrival-script.test.ts` this runs the REAL FILE (classic script,
 * `window` supplied as a parameter).
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dir, '../../public/launch-forward.js'), 'utf8');
const ORIGIN = 'https://app.example.test';
const CODE = '#v1;code=fy_example_not_a_key';

/** Runs the script on the front page; returns the consumer the browser would call per launch and what was replaced. */
function boot(queue?: unknown) {
  const replaced: string[] = [];
  const window = {
    location: { origin: ORIGIN, replace: (to: string) => void replaced.push(to) },
    ...(queue === undefined ? {} : { launchQueue: queue }),
  };
  new Function('window', 'URL', source)(window, URL);
  return replaced;
}

function withQueue() {
  let consumer: ((params: unknown) => void) | undefined;
  const replaced = boot({
    setConsumer: (next: (params: unknown) => void) => {
      consumer = next;
    },
  });
  return { replaced, launch: (targetURL: unknown) => consumer?.({ targetURL }) };
}

describe('the front page reads launchQueue', () => {
  test('the plain start comes first and the link after it: the link opens, the start moves nothing', () => {
    const { replaced, launch } = withQueue();
    launch(`${ORIGIN}/`);
    launch(`${ORIGIN}/pair${CODE}`);
    expect(replaced).toEqual([`/pair${CODE}`]);
  });

  test('two links: both are replaced to in order, so the latest wins', () => {
    const { replaced, launch } = withQueue();
    launch(`${ORIGIN}/pair#v1;code=first`);
    launch(`${ORIGIN}/join#v1;code=second`);
    expect(replaced).toEqual(['/pair#v1;code=first', '/join#v1;code=second']);
  });

  test('every kind of link keeps its path, query and fragment', () => {
    const { replaced, launch } = withQueue();
    launch(`${ORIGIN}/d/d1/ferrets/f1/chat?ask=A3`);
    launch(`${ORIGIN}/settings`);
    launch(`${ORIGIN}/app/`);
    launch(`${ORIGIN}/shared#v1;code=x`);
    expect(replaced).toEqual(['/d/d1/ferrets/f1/chat?ask=A3', '/settings', '/app/', '/shared#v1;code=x']);
  });

  test('a foreign origin, javascript:, data:, a relative or broken string, and no address open nothing', () => {
    const { replaced, launch } = withQueue();
    for (const target of [
      'https://elsewhere.example.test/pair#v1;x',
      'http://app.example.test/pair',
      'javascript:alert(1)',
      'data:text/html,<p>x</p>',
      '/pair#v1;relative',
      'http://[bad',
      `${ORIGIN}//evil.example.test/x`,
      `${ORIGIN}/`,
      `${ORIGIN}/?stay`,
      `${ORIGIN}/get-started/`,
      `${ORIGIN}/no/such/page${CODE}`,
      '',
      undefined,
      null,
      42,
    ])
      launch(target);
    expect(replaced).toEqual([]);
  });

  test('a launch with no params object, or params that throw, opens nothing and does not throw', () => {
    let consumer: ((params: unknown) => void) | undefined;
    const replaced = boot({
      setConsumer: (next: (params: unknown) => void) => {
        consumer = next;
      },
    });
    expect(() => consumer?.(undefined)).not.toThrow();
    expect(() => consumer?.(null)).not.toThrow();
    expect(replaced).toEqual([]);
  });

  test('a browser without launchQueue (Safari, Firefox), or a queue that refuses a consumer, is left alone', () => {
    expect(boot()).toEqual([]);
    expect(boot({})).toEqual([]);
    expect(
      boot({
        setConsumer: () => {
          throw new Error('refused');
        },
      }),
    ).toEqual([]);
  });
});

describe('the places it forwards to', () => {
  test('are exactly the first segments of the app’s `/app/ 200` lines in public/_redirects (a new page cannot be forgotten)', () => {
    const redirects = readFileSync(join(import.meta.dir, '../../public/_redirects'), 'utf8');
    const served = new Set(
      redirects
        .split('\n')
        .map(line => line.trim().split(/\s+/u))
        .filter(([pattern, target, status]) => pattern?.startsWith('/') && target === '/app/' && status === '200')
        .map(([pattern]) => (pattern ?? '').split('/')[1] ?? ''),
    );
    const listed = /var PLACES = \[([^\]]*)\]/u.exec(source)?.[1] ?? '';
    const places = new Set([...listed.matchAll(/'([^']+)'/gu)].map(match => match[1] ?? ''));
    expect([...places].sort()).toEqual([...served].sort());
  });
});

describe('the front page loads it', () => {
  test('as a same-origin file (never inline, so the pinned hashes stay), after arrival.js, which stays the first script', () => {
    const page = readFileSync(join(import.meta.dir, '../../index.html'), 'utf8');
    const arrival = page.indexOf('<script src="/arrival.js" data-drop></script>');
    const forward = page.indexOf('<script src="/launch-forward.js"></script>');
    expect(arrival).toBeGreaterThan(-1);
    expect(forward).toBeGreaterThan(arrival);
    expect(page.indexOf('<script')).toBe(arrival);
    // The app's own page (the installed app's document) reads launchQueue in the module graph, not here.
    expect(readFileSync(join(import.meta.dir, '../../app/index.html'), 'utf8')).not.toContain('launch-forward');
  });
});
