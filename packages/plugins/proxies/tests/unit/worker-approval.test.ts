import { expect, test } from 'bun:test';
import { workerApprovalRoutes } from '../../daemon/worker-approval.ts';
import { PROXIES_CONFIG } from '../../contract/index.ts';

const grant = (worker: string) => ({
  worker,
  workerName: 'Mac mini',
  proxy: 'us1',
  signIn: { url: 'http://proxy.example:8080' },
});
const WORKER = `fy_device_id_${'w'.repeat(22)}`;
test('a worker removal patches only its approval and refuses invalid ids or unsuccessful persistence', async () => {
  const patches: unknown[] = [];
  let kind = 'written';
  const routes = workerApprovalRoutes({
    file: () => ({ machine: { workerApprovals: [grant(WORKER), grant(`fy_device_id_${'o'.repeat(22)}`)] } }) as never,
    writeAsOwner: async (def, name, edit) => {
      expect(def).toBe(PROXIES_CONFIG);
      expect(name).toBeUndefined();
      patches.push(edit);
      return { kind, etag: 'new', loosened: [] } as never;
    },
  });
  const call = (id: string) =>
    routes['DELETE /v1/proxies/workers/:worker']({ params: new Map([['worker', id]]) } as never);
  await expect(call('mac')).rejects.toThrow('device id');
  await call(WORKER);
  expect(patches[0]).toEqual({
    patch: { machine: { workerApprovals: [grant(`fy_device_id_${'o'.repeat(22)}`)] } },
    within: ['machine'],
  });
  kind = 'refused';
  await expect(call(WORKER)).rejects.toThrow('could not be removed');
});
