import { describe, expect, test } from 'bun:test';
import { type AddressBrowser, AddressTaker, EARLY_ARRIVAL_KEY, HELD_FOR_MS } from '../../../src/router/address.ts';
import { openLaunchLink } from '../../../src/shell/launch-link-taps.tsx';
import { LaunchInbox, type LaunchOpen } from '../../../src/shell/launch-links.ts';
import type { ShellRuntime } from '../../../src/shell/runtime.ts';

/**
 * What opening one tapped link does, with every collaborator a recording stand-in: the route table's say, the browser's own
 * repeat of the link that started the app, a person's second tap, the unsaved-changes question, and the order (the fragment
 * is taken only once the page may be left).
 */

const CODE = '#v1;code=fy_example_not_a_key';
const ORIGIN = 'https://app.example.test';

function setup(known: (pathname: string) => boolean) {
  const log: string[] = [];
  const runtime = {
    address: {
      arrive: (pathname: string) => {
        log.push(`arrive ${pathname}`);
        return '';
      },
    } as unknown as AddressTaker,
  } as unknown as ShellRuntime;
  const input = (leave: (proceed: () => void) => void) => ({
    runtime,
    routes: { parse: (pathname: string) => ({ kind: known(pathname) ? 'screen' : 'not-found' }) } as never,
    navigate: (to: string) => void log.push(`navigate ${to}`),
    leave,
  });
  return { log, input };
}

describe('openLaunchLink', () => {
  test('a known path: the fragment is taken, then the router moves to the path and query only', () => {
    const { log, input } = setup(() => true);
    openLaunchLink(
      { pathname: '/pair', search: '?x=1', hash: CODE },
      input(proceed => proceed()),
    );
    expect(log).toEqual(['arrive /pair', 'navigate /pair?x=1']);
    expect(log.join(' ')).not.toContain('v1;');
  });

  test('a path the app does not know opens nothing and takes nothing', () => {
    const { log, input } = setup(() => false);
    openLaunchLink(
      { pathname: '/no/such', search: '', hash: CODE },
      input(proceed => proceed()),
    );
    expect(log).toEqual([]);
  });

  test('the browser’s own repeat is dropped; the SAME address tapped by a person opens (a second try after a failure)', () => {
    const { log, input } = setup(() => true);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE, repeat: true },
      input(proceed => proceed()),
    );
    expect(log).toEqual([]);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      input(proceed => proceed()),
    );
    expect(log).toEqual(['arrive /pair', 'navigate /pair']);
  });

  test('a page with unsaved changes asks first: on Stay nothing is taken or moved, on Leave it opens', () => {
    const stay = setup(() => true);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      stay.input(() => {}),
    );
    expect(stay.log).toEqual([]);
    let proceed: (() => void) | undefined;
    const leave = setup(() => true);
    openLaunchLink(
      { pathname: '/pair', search: '', hash: CODE },
      leave.input(next => {
        proceed = next;
      }),
    );
    expect(leave.log).toEqual([]);
    proceed?.();
    expect(leave.log).toEqual(['arrive /pair', 'navigate /pair']);
  });
});

/** Everything a launch does from the inbox to the router, for a document opened at `openedAs`. */
function through(openedAs: string, launches: readonly string[]) {
  const moved: string[] = [];
  const opened: LaunchOpen[] = [];
  const inbox = new LaunchInbox(ORIGIN, undefined, openedAs);
  for (const target of launches) inbox.receive({ targetURL: `${ORIGIN}${target}` });
  const { input } = setup(() => true);
  inbox.subscribe(open => {
    opened.push(open);
    openLaunchLink(open, { ...input(proceed => proceed()), navigate: to => void moved.push(to) });
  });
  return { moved, opened };
}

describe('the link that STARTED the app is queued once more by the browser', () => {
  test('a chat link with no fragment: the repeat adds no second, equal history entry', () => {
    const run = through('/d/m1/ferrets/f1/chat', ['/d/m1/ferrets/f1/chat']);
    expect(run.opened.map(open => open.repeat)).toEqual([true]);
    expect(run.moved).toEqual([]);
  });

  test('a link with a fragment: the page already holds it (the early script took it), the repeat is dropped', () => {
    const pair = { plugin: 'access', id: 'pair', path: '/pair', label: 'pair' };
    const writes: unknown[] = [];
    const browser = {
      location: { pathname: '/pair', search: '', hash: '' },
      history: {
        state: null,
        replaceState: (...args: unknown[]) => void writes.push(args),
        pushState: (...args: unknown[]) => void writes.push(args),
      },
      // what public/arrival.js hands over when the page was opened at /pair#v1…
      [EARLY_ARRIVAL_KEY]: () => ({ pathname: '/pair', hash: CODE, remainingMs: HELD_FOR_MS }),
    } as unknown as AddressBrowser;
    const taker = new AddressTaker(
      [{ plugin: 'access', decl: { form: 'path', screen: 'pair' }, screen: pair }],
      browser,
    );
    expect(taker.arrival('path:access.pair')).toBe(1);
    const moved: string[] = [];
    const inbox = new LaunchInbox(ORIGIN, undefined, '/pair');
    inbox.receive({ targetURL: `${ORIGIN}/pair${CODE}` });
    inbox.subscribe(open =>
      openLaunchLink(open, {
        runtime: { address: taker } as unknown as ShellRuntime,
        routes: { parse: () => ({ kind: 'screen' }) } as never,
        navigate: to => void moved.push(to),
        leave: proceed => proceed(),
      }),
    );
    expect(moved).toEqual([]);
    expect(taker.arrival('path:access.pair')).toBe(1);
    expect(writes.some(call => JSON.stringify(call).includes('v1;'))).toBe(false);
  });

  test('a DIFFERENT link in the queue at boot opens', () => {
    expect(through('/pair', ['/join#v1;code=x']).moved).toEqual(['/join']);
  });

  test('a slow phone: the launch is judged when it ARRIVES, so a router that subscribes 10 s later still drops the repeat', () => {
    let now = 0;
    const clock = { now: () => now, after: () => {} };
    const inbox = new LaunchInbox(ORIGIN, clock, '/d/m1/ferrets/f1/chat');
    inbox.receive({ targetURL: `${ORIGIN}/d/m1/ferrets/f1/chat` }); // ms after setConsumer
    now = 10_000; // the app only mounts now
    const seen: LaunchOpen[] = [];
    inbox.subscribe(open => void seen.push(open));
    expect(seen.map(open => open.repeat)).toEqual([true]);
  });

  test('a tap on the same address after the boot window is a person’s: it opens (the second try after a failure)', () => {
    let now = 10_000;
    const clock = { now: () => now, after: () => {} };
    const inbox = new LaunchInbox(ORIGIN, clock, '/pair');
    const seen: LaunchOpen[] = [];
    inbox.subscribe(open => void seen.push(open));
    now = 20_000;
    inbox.receive({ targetURL: `${ORIGIN}/pair${CODE}` });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.repeat).toBeUndefined();
  });
});
