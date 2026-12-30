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
import { waitFor } from '../../support/wait-for.ts';

/** One CDP call on Chrome's own endpoint (never a page's). */
async function cookiesAt(endpoint: string): Promise<string[]> {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Storage.getCookies', params: {} }));
    socket.onerror = () => reject(new Error('Chrome inspection failed'));
    socket.onmessage = event => {
      const reply = JSON.parse(String(event.data)) as { id?: number; result?: { cookies: { name: string }[] } };
      if (reply.id !== 1) return;
      socket.close();
      resolve((reply.result?.cookies ?? []).map(cookie => cookie.name));
    };
  });
}

/**
 * THE WORKER IS GONE, AND CHROME IS ENDED BY THE DAEMON ALONE: nobody can ask Chrome to close, so the signal is all there is. It is
 * SIGINT (Chrome's orderly shutdown), because SIGTERM ends Chrome without writing what is younger than its last write: a cookie of a
 * day a site just set would be lost with it.
 */
it('should still have a cookie a site set after the worker was killed and the daemon ended Chrome by itself', async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-cookie-dead-worker-'));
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
  const workers = REAL_WORKER();
  const browserOn = async () => {
    const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
    const port = probe.port as number;
    probe.stop(true);
    const service = new BrowserSessionService(
      { get: async () => ({}) },
      new NodeSessionBrowserLauncher(
        new BrowserProfileStore(root),
        workers.start,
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
    // Act — the site signs the person in; the worker is killed a moment later; the daemon reaps Chrome.
    const first = await browserOn();
    await first.service.openPage('s1', 'one', { url: `${site.url}start` });
    await Bun.sleep(1_500);
    workers.crash(0, 'SIGKILL');
    await waitFor(
      () => first.service.overview().state === 'stopped',
      'the daemon to end the browser of the dead worker',
    );

    // Assert — the next browser on the same profile has the cookie.
    const second = await browserOn();
    await second.service.openPage('s1', 'two', { url: `${site.url}again` });
    const next = (await fetch(`http://127.0.0.1:${second.port}/json/version`).then(
      async response => await response.json(),
    )) as { webSocketDebuggerUrl: string };
    should(await cookiesAt(next.webSocketDebuggerUrl)).containEql('session');
  } finally {
    for (const service of started) await service.closeAll().catch(() => undefined);
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
