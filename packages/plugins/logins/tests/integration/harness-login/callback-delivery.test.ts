/**
 * Delivering a Codex callback address, against a real listener on this machine.
 *
 * The listener stands in for Codex's own `codex login` server and answers the way codex-cli 0.145.0 was
 * measured to: a redirect for a good callback, `400 State mismatch` for a stale one, `404` elsewhere.
 */
import { afterEach, describe, it } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import should from 'should';
import { deliverCodexCallback as deliverWith } from '../../../daemon/adapters/harness-login/callback-delivery.ts';
import { deliverCallback as deliverCodexCallback, realClock, realFetch } from '../../support/real-ports.ts';

const servers: { stop(force?: boolean): unknown }[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** A loopback listener that answers every request with `answer`, recording what it was asked. */
function listener(answer: (url: URL) => Response | Promise<Response>): {
  readonly port: number;
  readonly asked: URL[];
} {
  const asked: URL[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      asked.push(url);
      return answer(url);
    },
  });
  servers.push(server);
  return { port: server.port ?? 0, asked };
}

const QUERY = 'code=code-TESTONLY&state=STATE';

describe('deliverCodexCallback', () => {
  it('should GET the callback on loopback, then open Codex’s own last page once, without what its address carries', async () => {
    // Arrange: Codex names its last page with the person's identity token in the query, and ends when the page is asked for.
    const codex = listener(url =>
      url.pathname === '/auth/callback'
        ? new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${url.port}/success?id_token=identity-TESTONLY&needs_setup=false` },
          })
        : new Response('ok'),
    );

    // Act
    const actual = await deliverCodexCallback({ port: codex.port, path: '/auth/callback', query: QUERY });

    // Assert
    should(actual).equal('delivered');
    should(codex.asked.map(url => `${url.hostname}${url.pathname}${url.search}`)).deepEqual([
      `127.0.0.1/auth/callback?${QUERY}`,
      '127.0.0.1/success',
    ]);
  });

  it('should open nothing else Codex’s answer names', async () => {
    // Arrange: another machine, another port here, another page here, and words that are no address.
    const elsewhere = listener(() => new Response('ok'));
    const named = [
      'https://chatgpt.com/success',
      `http://127.0.0.1:${elsewhere.port}/success`,
      'http://127.0.0.1:PORT/other',
      'https://127.0.0.1:PORT/success',
      '/success',
    ];
    for (const location of named) {
      const codex = listener(
        url => new Response(null, { status: 302, headers: { location: location.replace('PORT', url.port) } }),
      );

      // Act
      const actual = await deliverCodexCallback({ port: codex.port, path: '/auth/callback', query: QUERY });

      // Assert
      should(actual).equal('delivered');
      should(codex.asked).have.length(1);
    }
    should(elsewhere.asked).be.empty();
  });

  it('should still count as delivered when Codex is gone before its last page is read', async () => {
    // Arrange: the listener closes itself the moment the page is asked for.
    const codex = listener(url => {
      if (url.pathname === '/auth/callback')
        return new Response(null, { status: 302, headers: { location: `http://localhost:${url.port}/success` } });
      servers.at(-1)?.stop(true);
      return new Response('ok');
    });

    should(await deliverCodexCallback({ port: codex.port, path: '/auth/callback', query: QUERY })).equal('delivered');
    should(codex.asked.map(url => url.pathname)).deepEqual(['/auth/callback', '/success']);
  });

  it('should wait five seconds for the last page and no longer', async () => {
    // Arrange: the page never answers. The real clock, with each wait written down and the short one cut to an instant.
    const waits: number[] = [];
    const clock: Parameters<typeof deliverWith>[1] = {
      after: (delay, run) => {
        waits.push(delay);
        return realClock.after(delay === 5_000 ? milliseconds(1) : delay, run);
      },
    };
    const codex = listener(url =>
      url.pathname === '/auth/callback'
        ? new Response(null, { status: 302, headers: { location: `http://localhost:${url.port}/success` } })
        : new Promise<Response>(() => undefined),
    );

    // Act
    const actual = await deliverWith(realFetch, clock)({ port: codex.port, path: '/auth/callback', query: QUERY });

    // Assert
    should(actual).equal('delivered');
    should(waits).deepEqual([600_000, 5_000]);
  });

  it('should count Codex’s own error page as delivered, because the exit says how it went', async () => {
    const codex = listener(() => new Response('<title>Codex Sign-in Error</title>', { status: 200 }));

    should(await deliverCodexCallback({ port: codex.port, path: '/auth/callback', query: QUERY })).equal('delivered');
  });

  it('should report a stale state or an unknown path as not waited for', async () => {
    const stale = listener(() => new Response('State mismatch', { status: 400 }));
    const elsewhere = listener(() => new Response('', { status: 404 }));

    should(await deliverCodexCallback({ port: stale.port, path: '/auth/callback', query: QUERY })).equal('refused');
    should(await deliverCodexCallback({ port: elsewhere.port, path: '/auth/callback', query: QUERY })).equal('refused');
  });

  it('should report nobody listening as unreachable', async () => {
    // Arrange — a port that was just released, so nothing is on it.
    const gone = listener(() => new Response('ok'));
    servers.pop()?.stop(true);

    // Act
    const actual = await deliverCodexCallback({ port: gone.port, path: '/auth/callback', query: QUERY });

    // Assert
    should(actual).equal('unreachable');
  });
});
