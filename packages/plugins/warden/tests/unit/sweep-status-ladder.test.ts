import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenReadScope } from '../../daemon/lib/ferret-view.ts';
import { at, enabled, harness, session } from './sweep-harness.ts';

const subject = () =>
  harness({
    config: enabled(),
    fleet: [session({ id: 'a' }), session({ id: 'b' }), session({ id: 'c' })],
    state: {
      recoveryEpisodes: { c: { episode: at(-10), at: at(-10), launch: 'L1', phase: 'pressed', pressedAt: at(-9) } },
    },
    ladderStep: id => (id === 'a' ? { step: 'checking', since: at(-5) } : id === 'b' ? { step: 'nudged' } : undefined),
  });

describe('the ladder in the status route', () => {
  it('should list every ferret on a step for the owner: checking, nudged and interrupted', async () => {
    const status = await subject().service.status();
    should(status.ladder).deepEqual([
      { ferret: 'c', step: 'interrupted', since: at(-9) },
      { ferret: 'a', step: 'checking', since: at(-5) },
      { ferret: 'b', step: 'nudged' },
    ]);
  });

  it('should list nothing, and omit the field, when no ferret is on a step', async () => {
    const status = await harness({ config: enabled(), fleet: [session({ id: 'a' })] }).service.status();
    should('ladder' in status).equal(false);
  });

  it('should narrow a scoped reader to its own lineage', async () => {
    const scope: WardenReadScope = { mayRead: id => id === 'a' };
    const scoped = await subject().service.status(undefined, scope);
    should(scoped.ladder).deepEqual([{ ferret: 'a', step: 'checking', since: at(-5) }]);
  });
});
