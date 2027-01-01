import { expect, test } from 'bun:test';
import type { AgentJob } from '../../../../contract/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { additivesFixture } from './additives-fixture.ts';

const job: AgentJob = { pid: 4242, command: 'bun run dev', age: '3m' };

function bound() {
  const f = additivesFixture();
  const asked: string[] = [];
  f.ports.agentJobs = {
    blocking: async ferret => {
      asked.push(`blocking ${ferret}`);
      return [job];
    },
    stop: async (ferret, stillMay) => {
      asked.push(`stop ${ferret} ${String(await stillMay())}`);
      return { stopped: [job], survivors: [] };
    },
    refusal: async (ferret, runtime, keep) => {
      asked.push(`refusal ${ferret} ${runtime} ${keep.model}`);
      return 'its conversation cannot go there';
    },
  };
  return { f, asked };
}

test('through the Warden’s port the agent’s jobs are read by the moves module', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'warden');
  expect(await port.backgroundJobs!(f.id)).toEqual([job]);
  expect(asked).toEqual([`blocking ${f.id}`]);
});

test('through the Warden’s port they are stopped by the moves module, which asks whether it still may', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'warden');
  expect(await port.stopBackgroundJobs!(f.id, async () => true)).toEqual({ stopped: [job], survivors: [] });
  expect(asked).toEqual([`stop ${f.id} true`]);
});

test('whether a move would be refused is the Warden’s question alone, and the moves module answers it', async () => {
  const { f, asked } = bound();
  const keep = { model: 'opus' };
  expect(await ferretsPort(f.service, 'warden').moveRefusal!(f.id, 'claude-b', keep)).toBe(
    'its conversation cannot go there',
  );
  expect(asked).toEqual([`refusal ${f.id} claude-b opus`]);
  await expect(ferretsPort(f.service, 'board').moveRefusal!(f.id, 'claude-b', keep)).rejects.toMatchObject({
    status: 403,
  });
  const without = additivesFixture();
  await expect(ferretsPort(without.service, 'warden').moveRefusal!(without.id, 'claude-b', keep)).rejects.toMatchObject(
    { status: 503, code: 'plugin_unavailable' },
  );
  expect(asked).toHaveLength(1);
});

test('no other consumer stops a ferret’s jobs, and without the moves module nobody does', async () => {
  const { f, asked } = bound();
  const yes = async () => true;
  await expect(ferretsPort(f.service, 'board').stopBackgroundJobs!(f.id, yes)).rejects.toMatchObject({ status: 403 });
  expect(asked).toEqual([]);
  const without = additivesFixture();
  await expect(ferretsPort(without.service, 'warden').stopBackgroundJobs!(without.id, yes)).rejects.toMatchObject({
    status: 503,
  });
});

test('no other consumer reads a ferret’s jobs, and nothing is asked of the moves', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'board');
  await expect(port.backgroundJobs!(f.id)).rejects.toMatchObject({ status: 403 });
  expect(asked).toEqual([]);
});

test('without the moves module the Warden’s read answers plugin_unavailable, never an empty list', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'warden');
  await expect(port.backgroundJobs!(f.id)).rejects.toMatchObject({ status: 503, code: 'plugin_unavailable' });
});
