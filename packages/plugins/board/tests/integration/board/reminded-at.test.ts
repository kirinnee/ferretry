import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { BoardPort } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { boardTestDb } from '../../support/board-db-rig.ts';

/**
 * `BoardApi.remindedAt`: when the sweep last reminded each open task's ferret, read from the sweep's own memory on a real boot.
 */
const SWEEP = manifest.data.state.find(candidate => candidate.name === 'sweep') as unknown as StateFileDef;

const boot = async () => {
  const capturing = {
    ...daemon,
    build: (ctx: never) => {
      const withWorkers = {
        ...(ctx as { kernel: object }),
        kernel: { ...(ctx as { kernel: object }).kernel, workers: boardTestDb().workers },
      };
      return (daemon.build as (ctx: never) => unknown)(withWorkers as never);
    },
  } as typeof daemon;
  return await testHost({
    plugins: [capturing],
    fakes: { asks: new StubAsksV2Store().view('board'), ferrets: new FakeFerrets() },
  });
};

test('a real boot names no reminded task before the sweep has run, and the instants the sweep wrote after', async () => {
  const host = await boot();
  try {
    expect(await host.provided(BoardPort).remindedAt()).toEqual({});
    host.state('board').plant(
      SWEEP,
      JSON.stringify({
        format: 1,
        sweptAt: '2026-11-07T09:00:00.000Z',
        nudged: { F7: '2026-11-07T08:30:00.000Z' },
        seen: {},
      }),
    );
    expect(await host.provided(BoardPort).remindedAt()).toEqual({ F7: '2026-11-07T08:30:00.000Z' });
  } finally {
    await host.stop();
  }
});
