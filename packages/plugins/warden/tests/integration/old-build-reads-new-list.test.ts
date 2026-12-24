import { describe, it } from 'bun:test';
import should from 'should';
import { WARDEN_STATE } from '../../contract/index.ts';
import { WardenStateFileSchema } from '../../contract/wire.ts';
import { StateMachineMembers } from '../../daemon/adapters/state-store.ts';
import { AUTO_MOVE_FAILED_REF, AutoMoveFailures } from '../../daemon/lib/auto-move-failures.ts';
import type { MachineAgendaPort } from '../../daemon/lib/machine-notices.ts';
import { wardenState } from '../support/kernel.ts';

/**
 * The OLD build (0cea98bb65) reads the file the NEW build wrote. `WardenStateFileSchema` (contract/wire.ts) and the file adapter
 * `StateMachineMembers` (daemon/adapters/state-store.ts) are unchanged since 0cea98bb65 (`git diff 0cea98bb65 -- <both>` is empty),
 * so they ARE the old build's reader here: the real adapter writes the document, the schema parses it, the adapter reads the members
 * back, and the old list's own reading (`entry[0]` the login, `entry[1]` the sentence, anything after ignored) is applied to them.
 */
describe('the old build reads the one list the new build wrote', () => {
  it('should parse the new document with the old schema and read the two first elements of every member', async () => {
    // Arrange: the real adapter over the real state file, the new list code on top
    const state = wardenState();
    const machine: MachineAgendaPort = { raiseOrUpdate: async () => undefined, resolve: async () => undefined };
    const failures = new AutoMoveFailures(
      new StateMachineMembers(state, AUTO_MOVE_FAILED_REF),
      machine,
      { current: async () => ({ agent: 'claude-a', name: 'Willow' }), candidate: async () => undefined },
      () => '2026-12-23T17:00:00.000Z',
    );

    // Act
    await failures.note('mxko2u9z-c3d4b16d', 'its login hit its limit', false, {
      kind: 'waiting',
      trigger: 'rate_limited',
      episode: 'e1',
      resetAtMs: Date.parse('2026-12-24T18:00:00.000Z'),
      looked: 'claude-b: no room',
    });

    // Assert: the OLD schema accepts the whole document ...
    const read = await state.read(WARDEN_STATE);
    should(read.ok).equal(true);
    should(WardenStateFileSchema.safeParse(read.ok ? read.value : undefined).success).equal(true);
    // ... and the OLD reading of a member is its login and its sentence.
    const members = await new StateMachineMembers(state, AUTO_MOVE_FAILED_REF).read();
    const old = Object.entries(members).map(([id, entry]) => ({ id, agent: entry[0], detail: entry[1] }));
    should(old).eql([{ id: 'mxko2u9z-c3d4b16d', agent: 'claude-a', detail: 'its login hit its limit' }]);
  });
});
