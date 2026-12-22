import { describe, it } from 'bun:test';
import should from 'should';
import { OriginFence, type FenceSession } from '../../../daemon/worker/origin-fence.ts';

function session(fail = false) {
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  let paused: Parameters<FenceSession['on']>[1] = () => undefined;
  const port: FenceSession = {
    on: (_event, listener) => {
      paused = listener;
    },
    send: async (method, params) => {
      sent.push({ method, params });
      if (fail && method !== 'Fetch.enable') throw new Error('closed');
    },
  };
  return { sent, port, request: (url: string) => paused({ requestId: 'r1', request: { url } }) };
}

describe('the machine password window origin fence', () => {
  it('installs before navigation and checks every same-origin request and redirect hop', async () => {
    const s = session();
    const fence = new OriginFence('https://site.example');
    await fence.install(s.port);
    should(s.sent[0]).eql({
      method: 'Fetch.enable',
      params: { patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
    });
    s.request('https://site.example/start');
    s.request('https://site.example/redirect');
    fence.check();
    should(s.sent.slice(1).map(item => item.method)).eql(['Fetch.continueRequest', 'Fetch.continueRequest']);
    s.request('https://evil.example/redirect');
    should(s.sent.at(-1)?.method).equal('Fetch.failRequest');
    should(() => fence.check()).throw();
    s.request('https://site.example/back');
    should(s.sent.at(-1)?.method).equal('Fetch.failRequest');
  });
  it('refuses invalid origins, HTTP, unreadable destinations, credentials and other ports', async () => {
    for (const origin of ['http://site.example', 'https://site.example/path', 'https://user:pass@site.example'])
      should(() => new OriginFence(origin)).throw();
    for (const url of [
      'http://site.example',
      'invalid',
      'https://user:pass@site.example',
      'https://site.example:444',
    ]) {
      const s = session();
      const fence = new OriginFence('https://site.example');
      await fence.install(s.port);
      s.request(url);
      should(s.sent.at(-1)?.method).equal('Fetch.failRequest');
      should(() => fence.check()).throw();
    }
  });
  it('stops when the browser cannot continue or refuse a request', async () => {
    const s = session(true);
    const fence = new OriginFence('https://site.example');
    await fence.install(s.port);
    s.request('https://site.example/x');
    await Promise.resolve();
    await Promise.resolve();
    should(() => fence.check()).throw();
  });
});

it('refuses popups, subframes and worker destinations before they can bypass the page fence', async () => {
  type Route = { request(): { frame(): unknown }; fallback(): Promise<void>; abort(): Promise<void> };
  let route: (route: Route) => Promise<void> = async () => undefined;
  const main = {};
  let closed = 0;
  const page = {
    mainFrame: () => main,
    context: () => ({
      close: async () => {
        closed += 1;
      },
      route: async (_pattern: string, handler: typeof route) => {
        route = handler;
      },
    }),
  };
  const s = session();
  const fence = new OriginFence('https://site.example');
  await fence.install(s.port, page as never);
  let continued = 0;
  let refused = 0;
  const request = (frame: () => unknown): Route => ({
    request: () => ({ frame }),
    fallback: async () => {
      continued += 1;
    },
    abort: async () => {
      refused += 1;
    },
  });
  await route(request(() => main));
  should(continued).equal(1);
  for (const frame of [
    () => ({}),
    () => {
      throw new Error('worker');
    },
  ])
    await route(request(frame));
  should(refused).equal(2);
  should(closed).equal(2);
  should(() => fence.check()).throw();
});
