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
});
