import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REMOTE_BROWSER_LAUNCH_VERSION } from '../../../contract/index.ts';
import { hostPorts } from '../../../daemon/worker/adapters/host-main.ts';
import { type HostPorts, startHost } from '../../../daemon/worker/host.ts';
import { fakeChild } from '../../support/worker/host-rig.ts';
import { waitFor } from '../../support/wait-for.ts';

/**
 * A SIGN-IN ON A WORKER COMPUTER OUTLIVES A BROWSER THAT IS CLOSED RIGHT AFTER IT. The host over its real ports and a real Chrome; the program
 * that would drive it is a stand-in that only ends, so the signal the host ends Chrome with is all there is (a link that drops ends it the same way).
 */
const LAUNCH = JSON.stringify({
  v: REMOTE_BROWSER_LAUNCH_VERSION,
  proxy: null,
  identity: 'work',
  viewport: { width: 800, height: 600 },
  mode: 'headless',
  engine: 'chromium',
});

/** One call on Chrome's own endpoint (never a page's). */
async function call(endpoint: string, method: string, params: object = {}): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onerror = () => reject(new Error('Chrome could not be asked'));
    socket.onmessage = event => {
      const reply = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown> };
      if (reply.id !== 1) return;
      socket.close();
      resolve(reply.result ?? {});
    };
  });
}

const cookies = async (endpoint: string): Promise<string[]> =>
  ((await call(endpoint, 'Storage.getCookies')).cookies as { name: string }[]).map(cookie => cookie.name);

test('signed in and closed at once: still signed in at the next start', async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-host-kept-'));
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response('signed in', { headers: { 'set-cookie': 'session=guest; Max-Age=86400; Path=/' } }),
  });
  const browser = async () => {
    const worker = fakeChild((_signal, child) => child.exit(0));
    let endpoint = '';
    const said: unknown[] = [];
    const ports: HostPorts = {
      ...hostPorts(),
      environment: { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: root },
      stateDirectory: join(root, 'browsers'),
      stage: async () => join(root, 'stage'),
      startWorker: args => {
        endpoint = args[0] ?? '';
        return worker.handle;
      },
      say: record => void said.push(record),
    };
    const host = await startHost(ports, LAUNCH);
    if (host === undefined) throw new Error(`the browser did not start: ${JSON.stringify(said)}`);
    return { host, endpoint };
  };
  try {
    const first = await browser();
    try {
      await call(first.endpoint, 'Target.createTarget', { url: site.url.href });
      await waitFor(async () => (await cookies(first.endpoint)).includes('session'), 'the sign-in');
    } finally {
      first.host.stop();
      await first.host.ended;
    }
    const second = await browser();
    try {
      expect(await cookies(second.endpoint)).toContain('session');
    } finally {
      second.host.stop();
      await second.host.ended;
    }
  } finally {
    await site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
