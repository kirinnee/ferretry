import { describe, expect, test } from 'bun:test';
import { device, ferret, owner, testHost } from '@ferretry/kernel/testing';
import { DevicesChanged } from '@ferretry/plugin-access/contract';
import { LINK_CLOSES, REMOTES_PROTOCOL, RemotesAnswerSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const hello = JSON.stringify({
  t: 'hello',
  protocol: REMOTES_PROTOCOL,
  name: 'mac mini',
  capabilities: ['ios', 'watchos'],
});

const listed = async (host: Awaited<ReturnType<typeof testHost>>) =>
  RemotesAnswerSchema.parse((await host.request('GET', '/v1/remotes', { as: owner() })).json()).workers;

describe('remotes through the real host', () => {
  test('the list starts empty, and the link is listed once the worker has said hello', async () => {
    const host = await testHost({ plugins: [daemon] });
    expect(await listed(host)).toEqual([]);
    const link = await host.socket('/v1/remotes/link', { as: device(WORKER) });
    expect(link.response).toBeUndefined();
    link.handler?.fromClient(hello);
    expect(link.frames).toEqual([JSON.stringify({ t: 'welcome', protocol: REMOTES_PROTOCOL, worker: WORKER })]);
    expect(await listed(host)).toMatchObject([{ id: WORKER, name: 'mac mini', capabilities: ['ios', 'watchos'] }]);
    await host.stop();
  });

  test('the link is a worker’s: the owner on it, and a ferret, are refused and nothing is listed', async () => {
    const host = await testHost({ plugins: [daemon] });
    const asOwner = await host.socket('/v1/remotes/link', { as: owner() });
    expect(asOwner.response?.status).toBe(403);
    expect(asOwner.response?.json()).toMatchObject({ code: 'worker_only' });
    expect((await host.socket('/v1/remotes/link', { as: ferret('F1') })).response?.status).toBe(403);
    expect(await listed(host)).toEqual([]);
    await host.stop();
  });

  test('a device that may only use another capability cannot read the list; one that may use the fleet can', async () => {
    const host = await testHost({ plugins: [daemon] });
    expect((await host.request('GET', '/v1/remotes', { as: device('phone', ['terminal.use']) })).status).toBe(403);
    expect((await host.request('GET', '/v1/remotes', { as: device('phone', ['fleet.use']) })).status).toBe(200);
    expect((await host.request('GET', '/v1/remotes', { as: ferret('F1') })).status).toBe(403);
    await host.stop();
  });

  test('revoking the worker ends its link with 4403 and takes it off the list; another device’s change does nothing', async () => {
    const host = await testHost({ plugins: [daemon] });
    const link = await host.socket('/v1/remotes/link', { as: device(WORKER) });
    link.handler?.fromClient(hello);
    host.emit(DevicesChanged, { device: `fy_device_id_${'x'.repeat(22)}` as never, change: 'revoked' });
    await host.settle();
    expect(link.closed).toBeUndefined();
    host.emit(DevicesChanged, { device: WORKER as never, change: 'grants' });
    await host.settle();
    expect(link.closed).toBeUndefined();
    host.emit(DevicesChanged, { device: WORKER as never, change: 'revoked' });
    await host.settle();
    expect(link.closed).toEqual(LINK_CLOSES.revoked);
    expect(await listed(host)).toEqual([]);
    await host.stop();
  });

  test('an idle-expired worker is ended the same way', async () => {
    const host = await testHost({ plugins: [daemon] });
    const link = await host.socket('/v1/remotes/link', { as: device(WORKER) });
    link.handler?.fromClient(hello);
    host.emit(DevicesChanged, { device: WORKER as never, change: 'expired' });
    await host.settle();
    expect(link.closed).toEqual(LINK_CLOSES.revoked);
    await host.stop();
  });

  test('a malformed hello closes the link and lists nothing', async () => {
    const host = await testHost({ plugins: [daemon] });
    const link = await host.socket('/v1/remotes/link', { as: device(WORKER) });
    link.handler?.fromClient('{"t":"hello","protocol":"ferretry-remotes/1","name":"x","capabilities":["toaster"]}');
    expect(link.closed).toEqual({ code: LINK_CLOSES.badHello.code, reason: expect.stringContaining('"toaster"') });
    expect(await listed(host)).toEqual([]);
    await host.stop();
  });
});
