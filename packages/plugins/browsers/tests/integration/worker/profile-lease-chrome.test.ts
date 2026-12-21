import { it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';
import { waitFor } from '../../support/wait-for.ts';

/** Read a native Chrome window id, independently of the service's synthetic page ids. */
async function windowOf(endpoint: string, targetId: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    socket.onopen = () =>
      socket.send(JSON.stringify({ id: 1, method: 'Browser.getWindowForTarget', params: { targetId } }));
    socket.onerror = () => reject(new Error('Chrome window inspection failed'));
    socket.onmessage = event => {
      const reply = JSON.parse(String(event.data)) as { id?: number; result?: { windowId?: number } };
      if (reply.id !== 1) return;
      socket.close();
      if (typeof reply.result?.windowId === 'number') resolve(reply.result.windowId);
      else reject(new Error('Chrome did not identify the window'));
    };
  });
}

it('shares one profile browser with isolated windows, reaps the last close, and recovers a worker crash', async () => {
  // Arrange — the real profile store, Chrome child, worker process, and session service.
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-profile-lease-'));
  const site = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<p>shared profile</p>') });
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = probe.port as number;
  probe.stop(true);
  const workers = REAL_WORKER();
  const store = new BrowserProfileStore(root);
  const service = new BrowserSessionService(
    { get: async () => ({}) },
    new NodeSessionBrowserLauncher(
      store,
      workers.start,
      launcherPorts(),
      {
        FY_CHROME_BIN: chrome,
        PATH: process.env.PATH,
        HOME: process.env.HOME,
      },
      undefined,
      { cdpPort: async () => port, listenerProver: unprovenListenerProver() },
    ),
    () => Date.now(),
  );
  const lease = async () => JSON.parse(await readFile(store.paths('agent').leaseFile, 'utf8')) as { chromePid: number };
  try {
    // Act — both ferrets join one browser, but each owns its own native window.
    const [first, second] = await Promise.all([
      service.openPage('s1', 'one', { url: `${site.url}one` }),
      service.openPage('s2', 'two', { url: `${site.url}two` }),
    ]);
    const pid = (await lease()).chromePid;
    const version = (await fetch(`http://127.0.0.1:${port}/json/version`).then(
      async response => await response.json(),
    )) as { webSocketDebuggerUrl: string };
    const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then(
      async response => await response.json(),
    )) as { id: string; url: string }[];
    const windows = await Promise.all(
      targets
        .filter(target => target.url.startsWith(String(site.url)))
        .map(async target => await windowOf(version.webSocketDebuggerUrl, target.id)),
    );

    // Assert — one launch, two windows; the other ferret's id cannot be driven or resolved.
    should(workers.started()).equal(1);
    should(windows).have.length(2);
    should(new Set(windows).size).equal(2);
    should(await service.profileOf('s1', first.id)).equal('agent');
    should(await service.profileOf('s1', second.id)).be.undefined();
    const refused = await service.actOnPage('s1', second.id, { action: 'read' }).then(
      () => 'allowed',
      error => error.code,
    );
    should(refused).equal('not_found');
    const privatePage = await service.openPage('s1', 'private', { url: String(site.url), incognito: true });
    should(await service.profileOf('s1', privatePage.id)).be.undefined();
    await service.closePage('s1', privatePage.id);
    await service.closePage('s1', first.id);
    should(workers.terminated(0)).equal(false);
    should((await lease()).chromePid).equal(pid);
    await service.closePage('s2', second.id);
    should(service.overview().state).equal('stopped');
    should(workers.terminated(0)).equal(true);
    await should(readFile(store.paths('agent').leaseFile)).be.rejectedWith({ code: 'ENOENT' });

    // Act / Assert — the same profile is available again after close AND after a worker crash.
    const reopened = await service.openPage('s1', 'again');
    should(await service.profileOf('s1', reopened.id)).equal('agent');
    workers.crash(1);
    await waitFor(() => service.overview().state === 'stopped', 'the crashed profile browser to be reaped');
    await should(readFile(store.paths('agent').leaseFile)).be.rejectedWith({ code: 'ENOENT' });
    const recovered = await service.openPage('s2', 'recovered');
    should(await service.profileOf('s2', recovered.id)).equal('agent');
    // One over the crashed browser's Chrome, to see what was open before it was closed, and one with the fresh Chrome.
    should(workers.started()).equal(4);
  } finally {
    await service.closeAll();
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
