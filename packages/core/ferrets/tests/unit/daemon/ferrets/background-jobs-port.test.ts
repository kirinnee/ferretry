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
  };
  return { f, asked };
}

test('through the Warden’s port the agent’s jobs are read by the moves module', async () => {
  const { f, asked } = bound();
  const port = ferretsPort(f.service, 'warden');
  expect(await port.backgroundJobs!(f.id)).toEqual([job]);
  expect(asked).toEqual([`blocking ${f.id}`]);
});

test('a forced stop of the agent’s jobs is not on the port: nothing here can stop a process', () => {
  const { f } = bound();
  expect('stopBackgroundJobs' in ferretsPort(f.service, 'warden')).toBe(false);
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
