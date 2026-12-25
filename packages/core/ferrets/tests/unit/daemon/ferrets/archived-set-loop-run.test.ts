import { expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import { revivingService } from '../../../../daemon/lib/registry/archived-access.ts';

test('closing a run on an archived member brings it back first, like its neighbours; a read does not', async () => {
  const calls: string[] = [];
  const service = {
    setLoopRun: async (id: FerretId) => {
      calls.push(`set ${id}`);
    },
    get: async (id: FerretId) => {
      calls.push(`get ${id}`);
    },
  };
  const wrapped = revivingService(service, async (id, method) => {
    calls.push(`revive ${id} ${method}`);
  });
  await wrapped.setLoopRun('f1' as FerretId);
  await wrapped.get('f1' as FerretId);
  expect(calls).toEqual(['revive f1 POST', 'set f1', 'get f1']);
});
