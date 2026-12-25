import { describe, expect, test } from 'bun:test';
import type { HoldClock } from '../../../src/router/address.ts';
import { browserLaunchLinks, LaunchInbox, type LaunchOpen, launchOpenOf } from '../../../src/shell/launch-links.ts';

/**
 * A LINK TAPPED WITH THE INSTALLED APP OPEN: `launchQueue` hands it to the running page. What counts as a launch, what is
 * ignored, and the inbox that holds one until the app's router is up.
 */

const ORIGIN = 'https://app.example.test';
const CODE = '#v1;code=fy_example_not_a_key';

describe('launchOpenOf: only this origin’s own addresses open', () => {
  test('every kind of link keeps its path, query and fragment', () => {
    expect(launchOpenOf(`${ORIGIN}/pair${CODE}`, ORIGIN)).toEqual({ pathname: '/pair', search: '', hash: CODE });
    expect(launchOpenOf(`${ORIGIN}/join#v1;code=x`, ORIGIN)).toEqual({
      pathname: '/join',
      search: '',
      hash: '#v1;code=x',
    });
    expect(launchOpenOf(`${ORIGIN}/d/d1/ferrets/f1/chat?ask=A3`, ORIGIN)).toEqual({
      pathname: '/d/d1/ferrets/f1/chat',
      search: '?ask=A3',
      hash: '',
    });
    expect(launchOpenOf(`${ORIGIN}/d/d1/agenda#agenda/A3?machine=m`, ORIGIN)?.hash).toBe('#agenda/A3?machine=m');
  });

  test('a foreign origin, a broken or an absent address opens nothing', () => {
    for (const target of [
      'https://elsewhere.example.test/pair#v1;code=x',
      'javascript:alert(1)',
      'http://app.example.test/pair',
      'http://[bad',
      '/pair#v1;code=x',
      '',
      undefined,
      null,
      42,
      {},
    ])
      expect(launchOpenOf(target, ORIGIN)).toBeNull();
  });

  test('an address whose path starts with // never opens (it would read as another host), even on our origin', () => {
    for (const path of ['//evil.example.test/x', '//', '/\\\\evil.example.test/x'])
      expect(launchOpenOf(`${ORIGIN}${path}${CODE}`, ORIGIN)).toBeNull();
  });

  test('the front door an icon tap launches names no place, so it moves nothing; with a fragment or query it does', () => {
    for (const door of ['/', '/app', '/app/', '/app/#']) expect(launchOpenOf(`${ORIGIN}${door}`, ORIGIN)).toBeNull();
    expect(launchOpenOf(`${ORIGIN}/app/?x=1`, ORIGIN)).not.toBeNull();
    expect(launchOpenOf(`${ORIGIN}/${CODE}`, ORIGIN)).not.toBeNull();
  });
});

function clock(): HoldClock & { advance: (ms: number) => void } {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    after: (delayMs, run) => void timers.push({ at: now + delayMs, run }),
    advance: ms => {
      now += ms;
      for (const timer of timers.filter(t => t.at <= now)) timer.run();
    },
  };
}

describe('LaunchInbox', () => {
  test('a launch before the router is up is held and routed when it subscribes; the latest wins', () => {
    const inbox = new LaunchInbox(ORIGIN);
    inbox.receive({ targetURL: `${ORIGIN}/pair#v1;code=first` });
    inbox.receive({ targetURL: `${ORIGIN}/pair#v1;code=second` });
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed.map(open => open.hash)).toEqual(['#v1;code=second']);
  });

  test('a launch after it is up is routed at once, once; after the answer is called it is held again', () => {
    const inbox = new LaunchInbox(ORIGIN);
    const routed: LaunchOpen[] = [];
    const stop = inbox.subscribe(open => void routed.push(open));
    inbox.receive({ targetURL: `${ORIGIN}/pair#v1;code=a` });
    inbox.receive({ targetURL: `${ORIGIN}/pair#v1;code=a` });
    expect(routed).toHaveLength(2); // the same address twice is two launches
    stop();
    inbox.receive({ targetURL: `${ORIGIN}/join#v1;code=b` });
    expect(routed).toHaveLength(2);
    inbox.subscribe(open => void routed.push(open));
    expect(routed.at(-1)?.pathname).toBe('/join');
  });

  test('the plain start comes first in Chrome’s queue and the link after it: the link wins, in either order', () => {
    for (const queue of [
      ['/app/', '/pair'],
      ['/pair', '/app/'],
      ['/', '/pair', '/'],
    ]) {
      const inbox = new LaunchInbox(ORIGIN);
      for (const path of queue) inbox.receive({ targetURL: `${ORIGIN}${path}${path === '/pair' ? CODE : ''}` });
      const routed: LaunchOpen[] = [];
      inbox.subscribe(open => void routed.push(open));
      expect(routed.map(open => open.pathname)).toEqual(['/pair']);
    }
  });

  test('a launch with no address, a foreign one or a broken one changes nothing, even a held one', () => {
    const inbox = new LaunchInbox(ORIGIN);
    inbox.receive({ targetURL: `${ORIGIN}/pair${CODE}` });
    for (const params of [
      {},
      { targetURL: 'https://evil.example.test/pair#v1;x' },
      { targetURL: '/pair#v1;relative' },
      null,
      undefined,
    ])
      inbox.receive(params);
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed.map(open => open.pathname)).toEqual(['/pair']);
  });

  test('a live key nobody routed is dropped after two minutes', () => {
    const time = clock();
    const inbox = new LaunchInbox(ORIGIN, time);
    inbox.receive({ targetURL: `${ORIGIN}/pair${CODE}` });
    time.advance(120_000);
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed).toEqual([]);
  });
});

describe('browserLaunchLinks', () => {
  test('feeds the inbox from launchQueue (launches queued before the consumer came are delivered by the browser)', () => {
    let consumer: ((params: { targetURL?: unknown }) => void) | undefined;
    const inbox = browserLaunchLinks(
      { location: { origin: ORIGIN } },
      {
        launchQueue: {
          setConsumer: (next: (params: { targetURL?: unknown }) => void) => {
            consumer = next;
          },
        },
      },
    );
    consumer?.({ targetURL: `${ORIGIN}/share#v1;code=x` });
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed.map(open => open.pathname)).toEqual(['/share']);
  });

  test('a launch delivered at once in a RELOADED document is the browser’s replay and is ignored; a later tap is not', () => {
    const time = clock();
    let consumer: ((params: { targetURL?: unknown }) => void) | undefined;
    const inbox = browserLaunchLinks(
      { location: { origin: ORIGIN } },
      {
        performance: { getEntriesByType: () => [{ type: 'reload' }] },
        launchQueue: {
          setConsumer: (next: (params: { targetURL?: unknown }) => void) => {
            consumer = next;
          },
        },
      },
      time,
    );
    consumer?.({ targetURL: `${ORIGIN}/pair${CODE}` }); // the replay
    time.advance(2_000);
    consumer?.({ targetURL: `${ORIGIN}/share${CODE}` }); // a real tap
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed.map(open => open.pathname)).toEqual(['/share']);
  });

  test('a launch at the start of a NON-reload document (the link that started the app) is kept', () => {
    let consumer: ((params: { targetURL?: unknown }) => void) | undefined;
    const inbox = browserLaunchLinks(
      { location: { origin: ORIGIN } },
      {
        performance: { getEntriesByType: () => [{ type: 'navigate' }] },
        launchQueue: {
          setConsumer: (next: (params: { targetURL?: unknown }) => void) => {
            consumer = next;
          },
        },
      },
    );
    consumer?.({ targetURL: `${ORIGIN}/pair${CODE}` });
    const routed: LaunchOpen[] = [];
    inbox.subscribe(open => void routed.push(open));
    expect(routed).toHaveLength(1);
  });

  test('a browser without launchQueue (Firefox, Safari) or one that refuses a consumer still boots, with nothing to open', () => {
    for (const browser of [
      {},
      { launchQueue: undefined },
      { launchQueue: {} },
      {
        launchQueue: {
          setConsumer: () => {
            throw new Error('refused');
          },
        },
      },
    ]) {
      const routed: LaunchOpen[] = [];
      browserLaunchLinks({ location: { origin: ORIGIN } }, browser).subscribe(open => void routed.push(open));
      expect(routed).toEqual([]);
    }
  });
});
