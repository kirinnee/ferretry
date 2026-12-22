/**
 * The browser host with the REAL proxy sign-in relay. `startHost` starts the relay through `ProxySignInRelay.start`, which binds
 * a loopback port, so this is the one place the host is run with the listener it really starts. A unit test opens no socket:
 * tests/unit/worker/host.test.ts stands in for `start` there (this case lived in that file while a unit file could still listen).
 * The relay's own behaviour is tests/integration/proxy/sign-in-relay.test.ts; what is under proof here is the host over it.
 */
import { describe, expect, test } from 'bun:test';
import { startHost } from '../../../daemon/worker/host.ts';
import { go, world } from '../../support/worker/host-rig.ts';

describe('the browser host on a worker machine', () => {
  test('the proxy sign-in stays in this process: Chrome is pointed at a loopback relay, and no argument or environment holds it', async () => {
    const w = world();
    const host = await startHost(
      w.ports,
      go({
        proxy: {
          url: 'http://proxy.example:8080',
          bypass: ['<local>'],
          credentials: { username: 'alice', password: 'hunter2' },
        },
      }),
    );
    const args = w.started[0]?.args.join('\n') ?? '';
    expect(args).toMatch(/--proxy-server=http:\/\/127\.0\.0\.1:\d+/u);
    const everything = JSON.stringify([w.started, w.workers.map(worker => [worker.args, worker.env])]);
    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('alice');
    w.workers[0]?.child.exit(0);
    await host?.ended;
  });
});
