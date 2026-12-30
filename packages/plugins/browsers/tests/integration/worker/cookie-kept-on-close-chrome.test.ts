import { it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';

/** One CDP call on Chrome's own endpoint (never a page's). */
async function cdp(endpoint: string, method: string): Promise<{ cookies?: { name: string; value: string }[] }> {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params: {} }));
    socket.onerror = () => reject(new Error('Chrome inspection failed'));
    socket.onmessage = event => {
      const reply = JSON.parse(String(event.data)) as { id?: number; result?: { cookies?: [] } };
      if (reply.id !== 1) return;
      socket.close();
      resolve(reply.result ?? {});
    };
  });
}

/**
 * A SIGN-IN'S COOKIE LASTS A DAY AND OUTLIVES THE BROWSER. A site sets it with Max-Age; the ferret's last page closes a moment later (the
 * browser ends); the next browser on the same profile still has it. Chrome writes the cookies it holds only now and then, so one that was
 * ended by a signal alone lost whatever was younger than its last write: the end now asks Chrome to close itself first.
 */
it('should still have a cookie a site set with Max-Age after the last page closed a moment later', async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-cookie-kept-'));
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    // Only the sign-in page sets the cookie: the page opened afterwards sets none, so what it finds was kept from before.
    fetch: request =>
      new Response('<p>site</p>', {
        headers: {
          'content-type': 'text/html',
          ...(new URL(request.url).pathname === '/start'
            ? { 'set-cookie': 'session=signed-in; Max-Age=86400; Path=/' }
            : {}),
        },
      }),
  });
  const started: BrowserSessionService[] = [];
  const browserOn = async () => {
    const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
    const port = probe.port as number;
    probe.stop(true);
    const service = new BrowserSessionService(
      { get: async () => ({}) },
      new NodeSessionBrowserLauncher(
        new BrowserProfileStore(root),
        REAL_WORKER().start,
        launcherPorts(),
        { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
        undefined,
        { cdpPort: async () => port, listenerProver: unprovenListenerProver() },
      ),
      () => Date.now(),
    );
    started.push(service);
    return { service, port };
  };
  try {
    // Act — the site signs the person in, then the last page closes at once (the browser ends with it).
    const first = await browserOn();
    const page = await first.service.openPage('s1', 'one', { url: `${site.url}start` });
    const live = (await fetch(`http://127.0.0.1:${first.port}/json/version`).then(
      async response => await response.json(),
    )) as { webSocketDebuggerUrl: string };
    should((await cdp(live.webSocketDebuggerUrl, 'Storage.getCookies')).cookies?.map(cookie => cookie.name)).containEql(
      'session',
    );
    await first.service.closePage('s1', page.id);
    should(first.service.overview().state).equal('stopped');

    // Assert — the next browser on the same profile has the cookie.
    const second = await browserOn();
    await second.service.openPage('s1', 'two', { url: `${site.url}again` });
    const next = (await fetch(`http://127.0.0.1:${second.port}/json/version`).then(
      async response => await response.json(),
    )) as { webSocketDebuggerUrl: string };
    const cookies = (await cdp(next.webSocketDebuggerUrl, 'Storage.getCookies')).cookies ?? [];
    should(cookies.map(cookie => cookie.name)).containEql('session');
  } finally {
    for (const service of started) await service.closeAll().catch(() => undefined);
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
