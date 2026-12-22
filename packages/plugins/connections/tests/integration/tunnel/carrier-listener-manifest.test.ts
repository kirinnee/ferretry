import { expect, test } from 'bun:test';
import type { CarrierKey } from '@ferretry/kernel/contract';
import { carrierListenerPort } from '../../../../../core/kernel/host/carrier-listener.ts';
import manifest from '../../../manifest.ts';

test('G15 the real manifest declares what the kernel checks: the tunnel carrier and its session socket may open a listener', async () => {
  const listener = carrierListenerPort({
    manifest: manifest as never,
    dispatcher: () => {
      throw new Error('no request in this test');
    },
    daemonId: 'fy_daemon_manifest_check',
    onStop: () => {},
    stopping: () => false,
  });
  const handle = await listener.open({
    carrier: 'tunnel' as CarrierKey,
    surface: { socket: 'GET /v1/rendezvous/:daemonId/client' },
  });
  expect(handle.port).toBeGreaterThan(0);
  await handle.close();
  await expect(
    listener.open({ carrier: 'tunnel' as CarrierKey, surface: { socket: 'GET /v1/carriers' } }),
  ).rejects.toThrow(/does not declare the socket/);
});
