import { describe, expect, it } from 'bun:test';
import {
  type IconLease,
  type IconSession,
  OneAtATime,
  fetchIcon,
  fetchIconVia,
  openIconLease,
} from '../../../daemon/worker/adapters/favicon-fetch.ts';
import { FAVICON_MAX_BYTES, FAVICON_MAX_REQUESTS } from '../../../daemon/worker/favicon.ts';

/**
 * The icon's own request, over a scripted DevTools session: what is asked of Chrome at every step, and that nothing is
 * ever let into the helper page.
 */
const PNG16 = Buffer.from(
  Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8, 6,
    0, 0, 0, 0, 0, 0, 0,
  ]),
);
const wait = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
const quickWait = async <T>(_ms: number, work: Promise<T>): Promise<T> =>
  await Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late')), 25))]);

const request = (url: string, headers: Record<string, string> = { 'User-Agent': 'Chrome' }, id = `r:${url}`) => ({
  requestId: id,
  request: { url, headers },
});
const response = (url: string, status: number, headers: { name: string; value: string }[] = [], id = `r:${url}`) => ({
  requestId: id,
  request: { url, headers: {} },
  responseStatusCode: status,
  responseHeaders: headers,
});

interface Call {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** A session whose `Page.navigate` plays `script` (events, in order, each after the last was answered). */
function scripted(
  script: (emit: (event: unknown) => Promise<void>) => Promise<void>,
  options: {
    stream?: unknown;
    chunks?: { data: string; base64Encoded?: boolean; eof?: boolean }[];
    navigate?: unknown;
  } = {},
) {
  const calls: Call[] = [];
  let listener: (event: unknown) => void = () => undefined;
  const queue = [...(options.chunks ?? [{ data: PNG16.toString('base64'), base64Encoded: true, eof: true }])];
  const session: IconSession = {
    on: (_event, handler) => {
      listener = handler;
    },
    send: async (method, params) => {
      calls.push({ method, params });
      if (method === 'Page.navigate') {
        if (options.navigate instanceof Error) throw options.navigate;
        if (options.navigate !== undefined) return options.navigate;
        return await new Promise(resolve => {
          void script(async event => {
            listener(event);
            await new Promise(next => setTimeout(next, 0));
          }).then(() => setTimeout(() => resolve({ errorText: 'net::ERR_FAILED' }), 5));
        });
      }
      if (method === 'Fetch.takeResponseBodyAsStream')
        return 'stream' in options ? { stream: options.stream } : { stream: 'S1' };
      if (method === 'IO.read') return queue.shift() ?? { data: '', eof: true };
      return {};
    },
  };
  return { session, calls, methods: () => calls.map(call => call.method) };
}

const implicit = { href: 'https://site.test/favicon.ico', explicit: false };
const explicit = { href: 'https://site.test/a.png', explicit: true };

describe('the helper page’s one request', () => {
  it('pauses every request, adds an icon Accept, and reads a 2xx body as a capped stream it then refuses to load', async () => {
    const run = scripted(async emit => {
      await emit(request(explicit.href));
      await emit(response(explicit.href, 200));
    });
    const reading = await fetchIconVia(run.session, wait, explicit);
    expect(reading.favicon).toBe(`data:image/png;base64,${PNG16.toString('base64')}`);
    const enable = run.calls.find(call => call.method === 'Fetch.enable');
    expect(enable?.params).toEqual({
      patterns: [
        { urlPattern: '*', requestStage: 'Request' },
        { urlPattern: '*', requestStage: 'Response' },
      ],
    });
    expect(run.calls.find(call => call.method === 'Page.navigate')?.params).toEqual({ url: explicit.href });
    const continued = run.calls.filter(call => call.method === 'Fetch.continueRequest');
    expect(continued).toHaveLength(1);
    const headers = (continued[0]?.params as { headers: { name: string; value: string }[] } | undefined)?.headers ?? [];
    expect(headers.find(header => header.name === 'Accept')?.value).toContain('image/');
    expect(headers.find(header => header.name === 'User-Agent')?.value).toBe('Chrome');
    // The byte cap is one byte past the limit; the response is closed and failed, never continued into the page.
    expect(run.calls.find(call => call.method === 'IO.read')?.params).toEqual({
      handle: 'S1',
      size: FAVICON_MAX_BYTES + 1,
    });
    expect(run.methods()).toContain('IO.close');
    expect(run.calls.at(-1)?.method).toBe('Fetch.failRequest');
    expect(run.calls.filter(call => call.method === 'Fetch.continueRequest')).toHaveLength(1);
  });

  it('stops reading at the limit: a body past it is "too large" and the rest is never taken', async () => {
    const full = { data: Buffer.alloc(FAVICON_MAX_BYTES + 1, 7).toString('base64'), base64Encoded: true };
    const run = scripted(
      async emit => {
        await emit(request(explicit.href));
        await emit(response(explicit.href, 200));
      },
      { chunks: [full, full, full] },
    );
    expect(await fetchIconVia(run.session, wait, explicit)).toEqual({ faviconWhy: 'too-large' });
    expect(run.methods().filter(method => method === 'IO.read')).toHaveLength(1);
  });

  it('joins a body that arrives in pieces, and treats a text chunk as bytes that are not a picture', async () => {
    const half = PNG16.length >> 1;
    const pieces = scripted(
      async emit => {
        await emit(request(explicit.href));
        await emit(response(explicit.href, 200));
      },
      {
        chunks: [
          { data: PNG16.subarray(0, half).toString('base64'), base64Encoded: true },
          { data: PNG16.subarray(half).toString('base64'), base64Encoded: true, eof: true },
        ],
      },
    );
    expect((await fetchIconVia(pieces.session, wait, explicit)).favicon).toStartWith('data:image/png;base64,');
    const text = scripted(
      async emit => {
        await emit(request(explicit.href));
        await emit(response(explicit.href, 200));
      },
      { chunks: [{ data: '<svg/>', base64Encoded: false, eof: true }] },
    );
    expect(await fetchIconVia(text.session, wait, explicit)).toEqual({ faviconWhy: 'unsupported' });
  });

  it('treats a read that returns nothing as an empty body, which is no picture', async () => {
    const run = scripted(
      async emit => {
        await emit(request(explicit.href));
        await emit(response(explicit.href, 200));
      },
      { chunks: [{ data: undefined as never, eof: true }] },
    );
    expect(await fetchIconVia(run.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
  });

  it('follows a redirect only after checking where it goes, and keeps an implicit icon on the document’s origin', async () => {
    const run = scripted(async emit => {
      await emit(request(implicit.href));
      await emit(response(implicit.href, 302, [{ name: 'Location', value: '/real.ico' }]));
      await emit(request('https://site.test/real.ico', {}, 'r2'));
      await emit(response('https://site.test/real.ico', 200, [], 'r2'));
    });
    expect((await fetchIconVia(run.session, wait, implicit)).favicon).toStartWith('data:image/png;base64,');
    // The redirect response itself is continued (to follow it) without a body being taken.
    expect(run.calls.filter(call => call.method === 'Fetch.takeResponseBodyAsStream')).toHaveLength(1);
  });

  it('refuses a cross-origin redirect of the implicit path before it is sent, with a reason, and reads nothing', async () => {
    const run = scripted(async emit => {
      await emit(request(implicit.href));
      await emit(response(implicit.href, 301, [{ name: 'location', value: 'https://evil.test/i.png' }]));
      await emit(request('https://evil.test/i.png', {}, 'r2'));
      // Anything else Chrome still reports after the refusal is failed too.
      await emit(response('https://evil.test/i.png', 200, [], 'r2'));
    });
    expect(await fetchIconVia(run.session, wait, implicit)).toEqual({ faviconWhy: 'unavailable' });
    expect(run.methods()).not.toContain('Fetch.takeResponseBodyAsStream');
    await new Promise(resolve => setTimeout(resolve, 30));
    const failed = run.calls.filter(call => call.method === 'Fetch.failRequest').map(call => call.params.requestId);
    expect(failed).toEqual(['r2', 'r2']);
  });

  it('lets an explicit link redirect to another origin, and refuses a first request that is not the named address', async () => {
    const run = scripted(async emit => {
      await emit(request(explicit.href));
      await emit(response(explicit.href, 307, [{ name: 'Location', value: 'https://cdn.test/a.png' }]));
      await emit(request('https://cdn.test/a.png', {}, 'r2'));
      await emit(response('https://cdn.test/a.png', 200, [], 'r2'));
    });
    expect((await fetchIconVia(run.session, wait, explicit)).favicon).toBeDefined();
    const wrong = scripted(async emit => {
      await emit(request('https://elsewhere.test/a.png'));
    });
    expect(await fetchIconVia(wrong.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
    expect(wrong.methods()).toContain('Fetch.failRequest');
    expect(wrong.methods()).not.toContain('Fetch.continueRequest');
  });

  it('gives up after a few requests, so a redirect loop ends', async () => {
    const run = scripted(async emit => {
      for (let hop = 1; hop <= FAVICON_MAX_REQUESTS + 1; hop += 1) {
        await emit(request(explicit.href, {}, `r${hop}`));
        await emit(response(explicit.href, 302, [{ name: 'Location', value: explicit.href }], `r${hop}`));
      }
    });
    expect(await fetchIconVia(run.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
    await new Promise(resolve => setTimeout(resolve, 30));
    // Each allowed request and each redirect answer is continued; the one past the limit never is.
    expect(run.calls.filter(call => call.method === 'Fetch.continueRequest')).toHaveLength(2 * FAVICON_MAX_REQUESTS);
  });

  it('answers "none" for a missing implicit icon and "unavailable" for a missing explicit one, for every non-picture answer', async () => {
    for (const [status, headers] of [
      [404, []],
      [500, []],
      [204 + 100, []],
      [302, []],
    ] as const) {
      for (const [target, why] of [
        [implicit, 'none'],
        [explicit, 'unavailable'],
      ] as const) {
        const run = scripted(async emit => {
          await emit(request(target.href));
          await emit(response(target.href, status, [...headers]));
        });
        expect(await fetchIconVia(run.session, wait, target)).toEqual({ faviconWhy: why });
        expect(run.methods()).not.toContain('Fetch.takeResponseBodyAsStream');
        expect(run.calls.at(-1)?.method).toBe('Fetch.failRequest');
      }
    }
    const errored = scripted(async emit => {
      await emit(request(implicit.href));
      await emit({ ...response(implicit.href, 200), responseStatusCode: undefined, responseErrorReason: 'Failed' });
    });
    expect(await fetchIconVia(errored.session, wait, implicit)).toEqual({ faviconWhy: 'none' });
  });

  it('is "unavailable" when Chrome gives no stream or an event it cannot read, and "none" when the navigation ends by itself', async () => {
    const noStream = scripted(
      async emit => {
        await emit(request(explicit.href));
        await emit(response(explicit.href, 200));
      },
      { stream: undefined },
    );
    expect(await fetchIconVia(noStream.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
    const garbled = scripted(async emit => {
      await emit('nonsense');
    });
    expect(await fetchIconVia(garbled.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
    const odd = scripted(async emit => {
      await emit({
        requestId: 'x',
        request: { url: 'https://site.test/a.png', headers: { A: 1 } },
        responseHeaders: 'no',
      });
    });
    expect(await fetchIconVia(odd.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
    expect(odd.calls.find(call => call.method === 'Fetch.continueRequest')?.params.headers).toEqual([
      { name: 'Accept', value: expect.stringContaining('image/') },
    ]);
    const blocked = scripted(async () => undefined, { navigate: { errorText: 'net::ERR_UNSAFE_PORT' } });
    expect(await fetchIconVia(blocked.session, wait, implicit)).toEqual({ faviconWhy: 'none' });
    const refused = scripted(async () => undefined, { navigate: new Error('Target closed') });
    expect(await fetchIconVia(refused.session, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
  });

  it('turns a step that throws into "unavailable" and never throws out of a paused request', async () => {
    const run = scripted(async emit => {
      await emit(request(explicit.href));
      await emit(response(explicit.href, 200));
    });
    const failing: IconSession = {
      on: run.session.on,
      send: async (method, params) => {
        if (method === 'Fetch.takeResponseBodyAsStream') throw new Error('gone');
        return await run.session.send(method, params);
      },
    };
    expect(await fetchIconVia(failing, wait, explicit)).toEqual({ faviconWhy: 'unavailable' });
  });
});

describe('a lookup in a context of its own', () => {
  function lease(events: string[], script: Parameters<typeof scripted>[0], tag = 'a'): IconLease {
    const run = scripted(script);
    return { session: run.session, close: async () => void events.push(`close ${tag}`) };
  }
  const ok = async (emit: (event: unknown) => Promise<void>): Promise<void> => {
    await emit(request(explicit.href));
    await emit(response(explicit.href, 200));
  };

  it('closes its context after an answer, and after a failure', async () => {
    const events: string[] = [];
    expect((await fetchIcon(async () => lease(events, ok), wait, explicit)).favicon).toBeDefined();
    expect(events).toEqual(['close a']);
    events.length = 0;
    await expect(
      fetchIcon(async () => lease(events, async () => await new Promise(() => undefined)), quickWait, explicit),
    ).rejects.toThrow('late');
    expect(events).toEqual(['close a']);
  });

  it('closes a context that opens after the lookup gave up on it, and reports the delay', async () => {
    const events: string[] = [];
    const late = async (): Promise<IconLease> => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return lease(events, ok, 'late');
    };
    await expect(fetchIcon(late, quickWait, explicit)).rejects.toThrow('late');
    expect(events).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(events).toEqual(['close late']);
  });

  it('is not held up by a context that will not close', async () => {
    const stuck: IconLease = { session: scripted(ok).session, close: async () => await new Promise(() => undefined) };
    expect((await fetchIcon(async () => stuck, quickWait, explicit)).favicon).toBeDefined();
  });

  it('opens a throwaway context with no viewport and no service workers, tells the worker of it, and gives its helper page’s session', async () => {
    const events: string[] = [];
    const session = scripted(ok).session;
    const context = {
      newPage: async () => 'page',
      newCDPSession: async (page: unknown) => {
        events.push(`session ${String(page)}`);
        return session;
      },
      close: async () => void events.push('close'),
    };
    const browser = {
      newContext: async (options: unknown) => {
        events.push(`context ${JSON.stringify(options)}`);
        return context;
      },
    };
    const opened = await openIconLease(browser, own => events.push(own === context ? 'adopted' : 'wrong'));
    expect(events).toEqual(['context {"viewport":null,"serviceWorkers":"block"}', 'adopted', 'session page']);
    expect(opened.session).toBe(session);
    await opened.close();
    expect(events.at(-1)).toBe('close');
  });

  it('discards the context when its helper page cannot be made', async () => {
    const events: string[] = [];
    const browser = {
      newContext: async () => ({
        newPage: async () => {
          throw new Error('no page');
        },
        newCDPSession: async () => scripted(ok).session,
        close: async () => void events.push('close'),
      }),
    };
    await expect(openIconLease(browser, () => undefined)).rejects.toThrow('no page');
    expect(events).toEqual(['close']);
  });
});

describe('one icon request at a time', () => {
  it('runs asked work in order, one piece at a time, and goes on after a failure', async () => {
    const turns = new OneAtATime();
    const events: string[] = [];
    const slow = async (name: string, ms: number, fail = false): Promise<string> => {
      events.push(`start ${name}`);
      await new Promise(resolve => setTimeout(resolve, ms));
      events.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    };
    const first = turns.run(() => slow('a', 20, true));
    const second = turns.run(() => slow('b', 1));
    const third = turns.run(() => slow('c', 1));
    await expect(first).rejects.toThrow('a');
    expect(await second).toBe('b');
    expect(await third).toBe('c');
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });
});
