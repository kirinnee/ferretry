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
    stop: async ferret => {
      asked.push(`stop ${ferret}`);
      return { stopped: [job], survivors: [] };
    },
  };
  return { f, asked };
}

test('through the Warden’s port the agent’s jobs are read and stopped by the moves module', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'warden');
  expect(await port.backgroundJobs!(f.id)).toEqual([job]);
  expect(await port.stopBackgroundJobs!(f.id)).toEqual({ stopped: [job], survivors: [] });
  expect(asked).toEqual([`blocking ${f.id}`, `stop ${f.id}`]);
});

test('no other consumer reads or stops a ferret’s jobs, and nothing is asked of the moves', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'board');
  await expect(port.backgroundJobs!(f.id)).rejects.toMatchObject({ status: 403 });
  await expect(port.stopBackgroundJobs!(f.id)).rejects.toMatchObject({ status: 403 });
  expect(asked).toEqual([]);
});

test('without the moves module the Warden’s read and stop answer plugin_unavailable, never an empty list', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'warden');
  for (const call of [() => port.backgroundJobs!(f.id), () => port.stopBackgroundJobs!(f.id)])
    await expect(call()).rejects.toMatchObject({ status: 503, code: 'plugin_unavailable' });
});
