import { expect, test } from 'bun:test';
import { type McpTokenBindingsFile, mcpOAuthSecretNames } from '../../contract/index.ts';
import { TokenLaunchBindings } from '../../daemon/lib/token-bindings.ts';

const names = mcpOAuthSecretNames('linear', 'https://mcp.example.test/mcp');
const bindings = new Map([[names.variable, names.access]]);
function world() {
  let file: McpTokenBindingsFile = { format: 1, launches: {} };
  let broken = false;
  const state = {
    read: async () => file,
    write: async (next: McpTokenBindingsFile) => {
      if (broken) throw new Error('disk');
      file = next;
    },
  };
  return {
    service: new TokenLaunchBindings(state),
    restart: () => new TokenLaunchBindings(state),
    fail: (value: boolean) => {
      broken = value;
    },
  };
}

test('only a matching committed launch may use the helper, including after a daemon restart', async () => {
  const { service, restart } = world();
  service.prepared('f1', bindings, 'one');
  expect([...(await service.committed('f1', 'old'))]).toEqual([]);
  await service.commit('f1', 'another-attempt', 'new');
  expect([...(await service.committed('f1', 'new'))]).toEqual([]);
  await service.commit('f1', 'one', 'new');
  expect([...(await restart().committed('f1', 'new'))]).toEqual([...bindings]);
  expect([...(await service.committed('f1', undefined))]).toEqual([]);
  expect([...(await service.committed('other', 'new'))]).toEqual([]);
  await service.commit('f1', 'one', 'still-new');
  expect([...(await service.committed('f1', 'still-new'))]).toEqual([]);
});

test('failed and superseded preparations cannot replace a committed binding', async () => {
  const { service, fail } = world();
  service.prepared('f1', bindings, undefined);
  await service.commit('f1', 'one', 'old');
  expect([...(await service.committed('f1', 'old'))]).toEqual([]);
  service.prepared('f1', bindings, 'one');
  await service.commit('f1', 'one', 'old');
  service.prepared('f1', new Map(), 'two');
  fail(true);
  await expect(service.commit('f1', 'two', 'new')).rejects.toThrow('disk');
  expect([...(await service.committed('f1', 'new'))]).toEqual([]);
  expect([...(await service.committed('f1', 'old'))]).toEqual([...bindings]);
  fail(false);
  await service.commit('f1', 'two', 'new');
  expect([...(await service.committed('f1', 'new'))]).toEqual([]);
  expect(await service.commit('f1', 'two', 'unrelated-receipt')).toBe(false);
});

test('a durable failed promotion is retried only for its coordinator-proved committed receipt, even after restart', async () => {
  let file: McpTokenBindingsFile = { format: 1, launches: {} };
  let failPublish = true;
  const state = {
    read: async () => file,
    write: async (next: McpTokenBindingsFile) => {
      if (failPublish && next.launches.f1 !== undefined) throw new Error('history unavailable');
      file = next;
    },
  };
  const service = new TokenLaunchBindings(state);
  await service.prepared('f1', bindings, 'one', true);
  await new TokenLaunchBindings(state).recover({ id: 'f1', launchId: 'unproved' });
  expect([...(await service.committed('f1', 'unproved'))]).toEqual([]);
  await expect(service.commit('f1', 'one', 'receipt')).rejects.toThrow('history unavailable');
  expect(file.promotions?.f1?.launchId).toBe('receipt');
  const restarted = new TokenLaunchBindings(state);
  await restarted.recover({ id: 'unknown' });
  await restarted.recover({ id: 'f1', launchId: 'another-receipt' });
  expect(await restarted.commit('f1', 'one', 'another-receipt')).toBe(false);
  expect(file.promotions?.f1?.launchId).toBe('receipt');
  failPublish = false;
  await restarted.recover({ id: 'f1', launchId: 'receipt' });
  expect([...(await restarted.committed('f1', 'receipt'))]).toEqual([...bindings]);
  expect(file.pending).toEqual({});
});

test('a failed durable preparation grants nothing, and the next one can save normally', async () => {
  const w = world();
  w.fail(true);
  await expect(w.service.prepared('f1', bindings, 'one', true)).rejects.toThrow('disk');
  expect([...(await w.restart().committed('f1', 'receipt'))]).toEqual([]);
  w.fail(false);
  await w.service.prepared('f1', bindings, 'two', true);
  expect(await w.service.commit('f1', 'two', 'receipt')).toBe(true);
});

test('a newer preparation cannot overwrite a durable proved receipt, and stop retires both records', async () => {
  let file: McpTokenBindingsFile = { format: 1, launches: {} };
  let failPublish = true;
  const state = {
    read: async () => file,
    write: async (next: McpTokenBindingsFile) => {
      if (failPublish && next.launches.f1 !== undefined) throw new Error('history unavailable');
      file = next;
    },
  };
  const service = new TokenLaunchBindings(state);
  await service.prepared('f1', bindings, 'one', true);
  await expect(service.commit('f1', 'one', 'receipt-one')).rejects.toThrow();
  await service.prepared('f1', new Map(), 'two', true);
  expect(file.promotions?.f1?.launchId).toBe('receipt-one');
  expect(file.pending?.f1?.attempt).toBe('two');
  failPublish = false;
  const restarted = new TokenLaunchBindings(state);
  await restarted.recover({ id: 'f1', launchId: 'receipt-one' });
  expect([...(await restarted.committed('f1', 'receipt-one'))]).toEqual([...bindings]);
  expect(file.pending?.f1?.attempt).toBe('two');
  await restarted.commit('f1', 'two', 'receipt-two');
  expect(file.promotions).toEqual({});
  expect([...(await restarted.committed('f1', 'receipt-two'))]).toEqual([]);
  await restarted.prepared('f1', bindings, 'three', true);
  failPublish = true;
  await expect(restarted.commit('f1', 'three', 'receipt-three')).rejects.toThrow();
  failPublish = false;
  await restarted.stopped('f1');
  expect(file.pending).toEqual({});
  expect(file.promotions).toEqual({});
  expect(await restarted.commit('f1', 'three', 'receipt-three')).toBe(false);
});

test('a newer preparation queued before an earlier promotion runs cannot steal that promotion candidate', async () => {
  const w = world();
  await w.service.prepared('f1', bindings, 'one', true);
  const first = w.service.commit('f1', 'one', 'receipt-one');
  const nextPreparation = w.service.prepared('f1', new Map(), 'two', true);
  expect(await first).toBe(true);
  await nextPreparation;
  expect([...(await w.service.committed('f1', 'receipt-one'))]).toEqual([...bindings]);
  expect(await w.service.commit('f1', 'two', 'receipt-two')).toBe(true);
});
