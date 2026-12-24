import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import { started, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * `FerretsApi.neverLaunched`: a POSITIVE proof only. A failed start, a cancelled one and a missing handle prove nothing, because an
 * abandoned launch writes the record back from BEFORE it. Fixture values only.
 */

type Claim = 'none' | 'unclaimed' | 'doubt';

function claiming(w: World, claim: Claim | Error): void {
  (w.ports as { session: unknown }).session = {
    ...w.ports.session,
    firstTurnClaim: async () => {
      if (claim instanceof Error) throw claim;
      return claim;
    },
  };
}

/** The record as an abandoned launch leaves it: written back from before any launch. */
function beforeLaunch(w: World, id: FerretId, over: Partial<FerretRecord> = {}): void {
  const record = w.registry.get(id);
  if (record === undefined) throw new Error('the fixture ferret exists');
  const { launchCount: _count, launches: _launches, harnessConversation: _conversation, ...rest } = record;
  w.registry.put({ ...rest, ...over } as typeof record);
}

async function fresh(w: World, over: Partial<FerretRecord> = {}): Promise<FerretId> {
  const id = (await started(w, 'Build the thing.')) as FerretId;
  beforeLaunch(w, id, over);
  return id;
}

describe('a ferret that never launched, and the ones that only look like it', () => {
  test('no launch, no conversation and no first-turn claim at all, or one that was never made, is proved', async () => {
    const w = await world();
    const id = await fresh(w);
    claiming(w, 'none');
    expect(await w.service.neverLaunched(id)).toBe(true);
    claiming(w, 'unclaimed');
    expect(await w.service.neverLaunched(id)).toBe(true);
  });

  test('a first task that was typed or begun, or any other turn, is a doubt, never $0', async () => {
    const w = await world();
    const id = await fresh(w);
    claiming(w, 'doubt');
    expect(await w.service.neverLaunched(id)).toBe('unknown');
    claiming(w, new Error('the turn documents cannot be read'));
    expect(await w.service.neverLaunched(id)).toBe('unknown');
  });

  test('first task typed, the pane died in startup and the record reads start_failed: still unknown, with the real ledger', async () => {
    const w = await world();
    const id = await fresh(w, { state: 'stopped', cause: { kind: 'start_failed' } } as Partial<FerretRecord>);
    expect(await w.service.neverLaunched(id)).toBe('unknown');
  });

  test('a launch counted or kept, a conversation, or another machine says false', async () => {
    const w = await world();
    claiming(w, 'none');
    const launched = await fresh(w, { launchCount: 1 });
    expect(await w.service.neverLaunched(launched)).toBe(false);
    const kept = await fresh(w, { launches: [{ at: new Date().toISOString(), fresh: true }] } as Partial<FerretRecord>);
    expect(await w.service.neverLaunched(kept)).toBe(false);
    const talked = await fresh(w, { harnessConversation: 'conv-1' });
    expect(await w.service.neverLaunched(talked)).toBe(false);
    const away = await fresh(w, { machine: 'other-host' } as Partial<FerretRecord>);
    expect(await w.service.neverLaunched(away)).toBe(false);
  });

  test('a fork waiting in the start line already names the conversation it copied: still proved; any other conversation is not', async () => {
    const w = await world();
    claiming(w, 'none');
    const copied = await fresh(w, {
      harnessConversation: 'conv-1',
      spendFrom: { conversation: 'conv-1', offset: 100 },
    });
    expect(await w.service.neverLaunched(copied)).toBe(true);
    const moved = await fresh(w, {
      harnessConversation: 'conv-2',
      spendFrom: { conversation: 'conv-1', offset: 100 },
    });
    expect(await w.service.neverLaunched(moved)).toBe(false);
  });

  test('an unknown ferret is a doubt', async () => {
    const w = await world();
    expect(await w.service.neverLaunched('mw7bp88g-00000009' as FerretId)).toBe('unknown');
  });
});

describe('the first-turn claim, read from the real session files', () => {
  const session = (w: World) => {
    const port = w.ports.session;
    if (port?.firstTurnClaim === undefined) throw new Error('the fixture has the real claim read');
    return port as typeof port & { firstTurnClaim: NonNullable<typeof port.firstTurnClaim> };
  };

  test('no turn document is none; the start’s own task never begun is unclaimed; begun, settled or with a later turn is doubt', async () => {
    const w = await world();
    const bare = (await started(w)) as FerretId;
    // `started` with no prompt writes no assigned task: nothing was ever said to it.
    expect(await session(w).firstTurnClaim(bare)).toBe('none');
    const task = 'Build the thing.';
    const asked = (await started(w)) as FerretId;
    await session(w).assign?.(asked, task);
    expect(await session(w).firstTurnClaim(asked)).toBe('unclaimed');
    // The first key is about to be typed: the claim is on the ledger, whether it lands or not.
    expect(await session(w).admitFirstTurn?.(asked, task)).toBe('perform');
    expect(await session(w).firstTurnClaim(asked)).toBe('doubt');
    await session(w).settleFirstTurn?.(asked, task);
    expect(await session(w).firstTurnClaim(asked)).toBe('doubt');
    // A later turn (a send or a revive) is never the start's own.
    const talked = (await started(w)) as FerretId;
    await session(w).assign?.(talked, task);
    await session(w).writeTurn?.(talked, 'A later message.');
    expect(await session(w).firstTurnClaim(talked)).toBe('doubt');
  });
});
