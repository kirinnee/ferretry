import { describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';

/**
 * TWO REAL LAUNCHES FORCED ONTO ONE PORT (split out of identities-parallel-chrome.test.ts, which it came from).
 *
 * The case is one real Chrome race and takes about 20 s by itself (the loser waits out its launch), so it is a file of its own: the
 * identities file holds the rest and each stays well under the 30 s a file may take. It builds its own launcher, profile root and
 * port and reads nothing from the identities file's shared state, so the two files can run in any order.
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();

/** A loopback port the system picks (port 0) and releases at once, for a launch that must be told its port. */
const freeRangePort = async (): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe.if(process.platform === 'linux')('two real launches forced onto one port', () => {
  it('should attach only the Chrome that bound the port when two real launches are forced onto the same port', async () => {
    const collisionRoot = await mkdtemp(join(tmpdir(), 'ferretry-identities-collision-'));
    const port = await freeRangePort();
    const collision = new NodeSessionBrowserLauncher(
      new BrowserProfileStore(collisionRoot),
      WORKERS.start,
      launcherPorts(),
      {
        FY_CHROME_BIN: chrome ?? undefined,
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        FONTCONFIG_FILE: process.env.FONTCONFIG_FILE,
      },
      undefined,
      { listenerProver: unprovenListenerProver(), cdpPort: async () => port },
    );
    const results = await Promise.allSettled([
      collision.launch({ width: 800, height: 600 }, 'one'),
      collision.launch({ width: 800, height: 600 }, 'two'),
    ]);
    try {
      should(results.filter(result => result.status === 'fulfilled')).have.length(1);
    } finally {
      for (const result of results) if (result.status === 'fulfilled') await result.value.close();
      await rm(collisionRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
