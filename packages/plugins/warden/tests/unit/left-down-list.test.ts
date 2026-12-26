import { describe, it } from 'bun:test';
import should from 'should';
import {
  LeftDownList,
  leftDownRef,
  type LeftCause,
  type MachineAgendaPort,
  type MachineMembersStore,
  type MachineRaise,
} from '../../daemon/lib/index.ts';

/** The notices one rig raised, newest last, and what each ref's members store holds (it survives a "restart"). */
function rig() {
  const stores = new Map<string, Record<string, readonly string[]>>();
  const raised: { ref: string; request: MachineRaise; members: readonly string[] }[] = [];
  const resolved: string[] = [];
  const storeOf = (ref: string): MachineMembersStore => ({
    read: async () => stores.get(ref) ?? {},
    write: async members => {
      stores.set(ref, { ...members });
    },
  });
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members = []) => {
      raised.push({ ref, request, members });
    },
    resolve: async ref => {
      resolved.push(ref);
    },
  };
  return { storeOf, machine, raised, resolved, mount: () => new LeftDownList(storeOf, machine) };
}

const SINCE = '2026-12-24T22:00:00.000Z';
const name = (index: number): string => `ferret-${String(index).padStart(2, '0')}`;
const id = (index: number): string => `my${String(index).padStart(6, '0')}x-aabbccdd`;

describe('the ferrets left stopped, one notice for all of one cause', () => {
  it('should keep ONE notice that grows when 1, 5, 6 and 6 ferrets are left in four looks, and name every one', async () => {
    // Arrange
    const r = rig();
    const list = r.mount();
    let next = 0;

    // Act: four looks
    for (const size of [1, 5, 6, 6]) {
      for (let count = 0; count < size; count += 1) {
        await list.note('too_old', id(next), name(next), `2026-12-24T22:${String(next).padStart(2, '0')}:00.000Z`);
        next += 1;
      }
    }

    // Assert: always the same ref, the last raise holds 1 + 5 + 6 + 6 = 18 names
    should(new Set(r.raised.map(entry => entry.ref))).deepEqual(new Set([leftDownRef('too_old')]));
    const last = r.raised.at(-1);
    should(last?.members).have.length(18);
    should(last?.request.title).equal('18 ferrets died too long ago to be started again');
    for (let index = 0; index < 18; index += 1)
      should(last?.request.context).containEql(`Ferret-${String(index).padStart(2, '0')}`);
    should(last?.request.context).containEql('`fy resume ' + id(0) + '`');
  });

  it('should still be one notice with every name after the daemon restarted in between', async () => {
    // Arrange
    const r = rig();
    await r.mount().note('too_old', id(1), name(1), SINCE);
    await r.mount().note('too_old', id(2), name(2), SINCE);

    // Act: a new list over the same stores, as after a restart
    await r.mount().note('too_old', id(3), name(3), SINCE);

    // Assert
    const last = r.raised.at(-1);
    should(last?.ref).equal(leftDownRef('too_old'));
    should([...(last?.members ?? [])].sort()).deepEqual([id(1), id(2), id(3)].sort());
  });

  it('should say "and N more" and where every ferret is listed when the names do not fit', async () => {
    // Arrange
    const r = rig();
    const list = r.mount();

    // Act: three hundred ferrets
    for (let index = 0; index < 300; index += 1) await list.note('too_old', id(index), name(index), SINCE);

    // Assert
    const context = String(r.raised.at(-1)?.request.context);
    should(context).match(/…and \d+ more\./u);
    should(context).containEql('`fy ps` lists every ferret');
    should(r.raised.at(-1)?.members).have.length(300);
  });

  it('should keep each cause in its own notice', async () => {
    // Arrange
    const r = rig();
    const list = r.mount();

    // Act
    const causes: readonly LeftCause[] = ['too_old', 'held_too_long', 'hourly_cap'];
    for (const [index, cause] of causes.entries()) await list.note(cause, id(index), name(index), SINCE);

    // Assert
    should(r.raised.map(entry => entry.ref)).deepEqual(causes.map(leftDownRef));
    should(r.raised.map(entry => entry.request.title)).deepEqual([
      'Ferret-00 died too long ago to be started again',
      'Ferret-01 waited too long for the busy computer',
      'Ferret-02 was started again too often',
    ]);
  });

  it('should drop a ferret that runs again, rename the notice, and close it when the last one is gone', async () => {
    // Arrange
    const r = rig();
    const list = r.mount();
    for (const index of [1, 2, 3]) await list.note('too_old', id(index), name(index), SINCE);

    // Act
    await list.reconcile(new Set([id(1), id(3)]));
    await list.reconcile(new Set([id(3)]));
    await list.reconcile(new Set());

    // Assert
    should(r.raised.at(-1)?.request.title).equal('Ferret-03 died too long ago to be started again');
    should(r.raised.at(-1)?.members).deepEqual([id(3)]);
    should(r.resolved).deepEqual([leftDownRef('too_old')]);
  });

  it('should raise nothing for a ferret already listed, and nothing when every one is still stopped', async () => {
    // Arrange
    const r = rig();
    const list = r.mount();
    await list.note('too_old', id(1), name(1), SINCE);
    const before = r.raised.length;

    // Act
    await list.note('too_old', id(1), name(1), SINCE);
    await list.reconcile(new Set([id(1)]));

    // Assert
    should(r.raised).have.length(before);
  });
});
