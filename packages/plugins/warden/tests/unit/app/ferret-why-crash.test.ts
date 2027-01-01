/** A crashed ferret's header says why it ended (the sentence `fy status` uses), in the slot "Stopped by you" has. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { readFerretWhy } from '../../../app/features/warden/use-ferret-why.ts';

const base = {
  id: 'mvuc7tsf-0c3d50df',
  name: 'denisha',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work/a',
  state: 'stopped',
  createdAt: '2026-11-07T00:00:00.000Z',
  stateAt: '2026-11-07T00:00:00.000Z',
};
const stopByYou = {
  at: '2026-12-19T11:00:00.000Z',
  act: 'stop',
  actor: { kind: 'owner' },
  reason: 'night',
  bootId: 'b',
};
const revive = {
  at: '2026-12-19T12:00:00.000Z',
  act: 'revive',
  actor: { kind: 'warden' },
  reason: 'it was down',
  bootId: 'b',
};
const byYou = { causes: [stopByYou] };
/** The ledger always writes a revive after the stop that preceded it: a ferret that crashed after a revive. */
const revivedAfterStop = { causes: [stopByYou, revive] };

const client = (row: Record<string, unknown>, causes: unknown): PluginClient =>
  ({ call: async (route: string) => (route === 'GET /v1/ferrets/:ferretId' ? { ...base, ...row } : causes) }) as never;

describe('readFerretWhy for a ferret that ended on its own', () => {
  it('should say the agent was killed by a signal when there is no stop cause at all', async () => {
    const why = await readFerretWhy(client({ cause: { kind: 'signal', signal: 15 } }, { causes: [] }), base.id);
    expect(why?.chip.label).toBe('Ended: the agent was killed by signal 15');
    expect(why?.kind === 'stopped' && why.actor).toBe('ended');
  });

  it('should say how it ended even when an older stop by the owner is still on record (it was revived, then crashed)', async () => {
    const why = await readFerretWhy(
      client({ cause: { kind: 'agent_crashed', exitCode: 2 } }, revivedAfterStop),
      base.id,
    );
    expect(why?.chip.label).toBe('Ended: the agent exited with code 2');
  });

  it('should keep saying the owner stopped it when that stop is the newest line, whatever the pane did before or after', async () => {
    // (a) the agent exited 0, then the owner ran `fy stop`: the cause stays clean_exit, the newest line is the stop.
    expect((await readFerretWhy(client({ cause: { kind: 'clean_exit' } }, byYou), base.id))?.chip.label).toBe(
      'Stopped by you',
    );
    // (b) a stop that was not confirmed, then the pane died by a signal: the stop is still the newest line.
    expect((await readFerretWhy(client({ cause: { kind: 'signal', signal: 15 } }, byYou), base.id))?.chip.label).toBe(
      'Stopped by you',
    );
  });

  it('should still say who stopped a ferret somebody stopped, and say nothing for a clean finish', async () => {
    expect((await readFerretWhy(client({ cause: { kind: 'stopped' } }, byYou), base.id))?.chip.label).toBe(
      'Stopped by you',
    );
    expect(await readFerretWhy(client({ cause: { kind: 'completed' } }, { causes: [] }), base.id)).toBeNull();
  });

  it('should leave a start that failed to the chat under the header, which says why, and never repeat it or an older stop', async () => {
    const cause = { kind: 'start_failed', explained: 'the shed is locked' };
    expect(await readFerretWhy(client({ cause }, { causes: [] }), base.id)).toBeNull();
    expect(await readFerretWhy(client({ cause }, byYou), base.id)).toBeNull();
  });
});
