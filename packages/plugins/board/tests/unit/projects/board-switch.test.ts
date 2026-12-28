import { describe, it } from 'bun:test';
import should from 'should';
import type { BoardSwitch } from '../../../contract/index.ts';
import { BoardSwitchService, type BoardSwitchStore, switchOf } from '../../../daemon/lib/projects/index.ts';
import { DOCS_ID, FERRETRY_ID } from './support.ts';

class MemoryStore implements BoardSwitchStore {
  readonly switches = new Map<string, BoardSwitch>();
  async read(projectId: string): Promise<BoardSwitch | null> {
    return this.switches.get(projectId) ?? null;
  }
  async set(projectId: string, on: boolean, at: string): Promise<BoardSwitch> {
    const stored = { projectId, on, setBy: 'owner', setAt: at } as BoardSwitch;
    this.switches.set(projectId, stored);
    return stored;
  }
}

const AT = '2026-11-01T12:00:00.000Z';
const world = () => {
  const store = new MemoryStore();
  return { store, service: new BoardSwitchService(store, { now: () => AT }) };
};

describe('switchOf', () => {
  it('should read a board nobody switched as on for a project, and off for work outside any project', () => {
    should(switchOf(null, FERRETRY_ID)).eql({ projectId: FERRETRY_ID, on: true, setBy: 'default', setAt: null });
    should(switchOf(null, 'unfiled')).eql({ projectId: 'unfiled', on: false, setBy: 'default', setAt: null });
  });

  it('should read a stored switch as it is', () => {
    for (const on of [true, false])
      for (const projectId of [FERRETRY_ID, 'unfiled'] as const) {
        const stored = { projectId, on, setBy: 'owner', setAt: AT } as BoardSwitch;
        should(switchOf(stored, projectId)).equal(stored);
      }
  });
});

describe('BoardSwitchService', () => {
  it('refuses either switch on an archived board and permits it after unarchive', async () => {
    // Arrange
    const store = new MemoryStore();
    let archived = true;
    const service = new BoardSwitchService(store, { now: () => AT }, async () => (archived ? 'ferretry' : undefined));
    // Act / Assert
    for (const on of [true, false])
      await should(service.set(FERRETRY_ID, on)).be.rejectedWith(/is archived.*Unarchive/u);
    should(store.switches.size).equal(0);
    should((await service.read(FERRETRY_ID)).setBy).equal('default');
    archived = false;
    should((await service.set(FERRETRY_ID, true)).on).be.true();
  });
  it('should have every project’s board on until the owner switches it off, and Unfiled off', async () => {
    const { service } = world();

    should(await service.isOn(FERRETRY_ID)).be.true();
    should(await service.isOn('unfiled')).be.false();
    should(await service.read(DOCS_ID)).eql({ projectId: DOCS_ID, on: true, setBy: 'default', setAt: null });
  });

  describe('whether a turn end may speak of work (remindsOf)', () => {
    const BEFORE = '2026-10-31T12:00:00.000Z';
    const AFTER = '2026-11-02T12:00:00.000Z';
    const since = { since: async () => AT };
    const make = (archived?: () => Promise<string | undefined>) => {
      const store = new MemoryStore();
      return { store, service: new BoardSwitchService(store, { now: () => AT }, archived, since) };
    };

    it('on by default: only of a ferret started, or a task made, since the default', async () => {
      const { service } = make();
      for (const [began, speaks] of [
        [[BEFORE], false],
        [[BEFORE, BEFORE], false],
        [[undefined], false],
        [['not a time'], false],
        [[AT], true],
        [[AFTER], true],
        [[AFTER, BEFORE], true],
        [[BEFORE, AFTER], true],
      ] as const)
        should(await service.remindsOf(FERRETRY_ID, began)).equal(speaks, JSON.stringify(began));
    });

    it('switched by the owner: on speaks to everybody, off to nobody', async () => {
      const { service } = make();
      await service.set(FERRETRY_ID, true);
      should(await service.remindsOf(FERRETRY_ID, [BEFORE])).be.true();
      await service.set(FERRETRY_ID, false);
      should(await service.remindsOf(FERRETRY_ID, [AFTER])).be.false();
      should(await service.remindsOf('unfiled', [AFTER])).be.false();
    });

    it('never on an archived project’s board, which takes no task, not even of a start', async () => {
      should(await make().service.takesStarts(FERRETRY_ID)).be.true();
      should(await make().service.takesStarts('unfiled')).be.false();
      const { service } = make(async () => 'ferretry');
      should(await service.remindsOf(FERRETRY_ID, [AFTER])).be.false();
      should(await service.takesStarts(FERRETRY_ID)).be.false();
    });
  });

  it('should record the owner switching a board on and off, at the instant it was thrown', async () => {
    const { service, store } = world();

    should(await service.set(FERRETRY_ID, true)).eql({ projectId: FERRETRY_ID, on: true, setBy: 'owner', setAt: AT });
    should(await service.isOn(FERRETRY_ID)).be.true();
    await service.set(DOCS_ID, false);
    should(await service.isOn(DOCS_ID)).be.false();
    should(await service.isOn(FERRETRY_ID)).be.true();

    await service.set(FERRETRY_ID, false);
    should(await service.isOn(FERRETRY_ID)).be.false();
    should(store.switches.get(FERRETRY_ID)?.setBy).equal('owner');
  });

  it('should let a damaged store refuse the read, not guess a board off', async () => {
    const service = new BoardSwitchService(
      {
        read: async () => {
          throw new Error('damaged');
        },
        set: async () => {
          throw new Error('damaged');
        },
      },
      { now: () => AT },
    );

    await service.isOn(FERRETRY_ID).then(
      () => {
        throw new Error('read an unreadable switch');
      },
      error => should(error.message).equal('damaged'),
    );
  });
});
