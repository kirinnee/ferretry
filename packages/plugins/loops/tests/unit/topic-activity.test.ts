import { describe, expect, test } from 'bun:test';
import type { WatchActivitySource } from '@ferretry/core-asks/contract/v2';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { TaskWorkStarted } from '@ferretry/plugin-board/contract';
import { loopsDaemon } from '../../daemon/index.ts';
import { memoryDb } from '../support/memory-db.ts';

const SPEC = {
  probe: { kind: 'command', target: 'tail -n 5 app.log', timeoutSec: 10 },
  everySec: 60,
  window: 'forever',
  rules: [{ kind: 'contains', text: 'ERROR' }],
  wake: 'fy-lead',
  decisionApi: false,
  modelFilter: false,
};

/** Loops over the test host, with the half captured so a test can ask what it offers `topic.activity` under key `loops`. */
const boot = async () => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('fy-lead') });
  const daemon = loopsDaemon(async () => memoryDb());
  const taken: { half?: { hooks: Record<string, unknown> } } = {};
  const capturing = {
    ...daemon,
    build: (ctx: never) => {
      const half = (daemon.build as (ctx: never) => unknown)(ctx);
      taken.half = half as never;
      return half;
    },
  } as typeof daemon;
  const gate = new StandInAdmission(() => ownerStanding());
  const host = await testHost({ plugins: [capturing], gate, fakes: { ferrets } });
  const source = (): WatchActivitySource => taken.half?.hooks['topic.activity:loops'] as WatchActivitySource;
  const started = () =>
    host.published.filter(event => event.event === TaskWorkStarted.name).map(event => event.payload);
  const call = async (method: string, path: string, body?: unknown) =>
    await host.request(method, path, body === undefined ? {} : { body });
  return { host, source, started, call };
};

describe('Loops’ half of topic.activity (key loops)', () => {
  test('it names the tasks whose watch is active, and a stopped watch drops out', async () => {
    const w = await boot();
    expect(await w.source().active()).toEqual([]);
    expect((await w.call('POST', '/v1/watches/F1', { spec: SPEC })).status).toBe(200);
    expect((await w.call('POST', '/v1/watches/F2', { spec: SPEC })).status).toBe(200);
    expect(await w.source().active()).toEqual(['F1', 'F2']);
    expect((await w.call('POST', '/v1/watches/F1/stop', {})).status).toBe(200);
    expect(await w.source().active()).toEqual(['F2']);
    await w.host.stop();
  });

  test('each start that is stored publishes board.task-work-started (a second start on the same task replaces the first and does too); a start that is refused publishes nothing', async () => {
    const w = await boot();
    expect((await w.call('POST', '/v1/watches/F1', { spec: SPEC })).status).toBe(200);
    expect(w.started()).toEqual([{ task: 'F1' }]);
    expect((await w.call('POST', '/v1/watches/F1', { spec: SPEC })).status).toBe(200);
    expect(w.started()).toEqual([{ task: 'F1' }, { task: 'F1' }]);
    expect((await w.call('POST', '/v1/watches/F2', { spec: { ...SPEC, everySec: 1 } })).status).toBe(400);
    expect(w.started()).toEqual([{ task: 'F1' }, { task: 'F1' }]);
    await w.host.stop();
  });
});
