import { describe, it } from 'bun:test';
import should from 'should';
import { AUTO_MOVE_FAILED_REF, AutoMoveFailures, WardenAutoMoveService } from '../../daemon/lib/index.ts';
import type { MachineAgendaPort, MachineMembersStore, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import type { MoveProposal } from '../../daemon/lib/move-proposal.ts';
import { enabled, NOW, session } from './sweep-harness.ts';

/** A ferret on `claude-a-wrapper` sitting on a limit that has not reset. */
const limited = (id = 's1') => {
  const view = session({ id, status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return {
    ...view,
    config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' },
  };
};

const config = enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true } });

class Members implements MachineMembersStore {
  value: Record<string, readonly string[]> = {};
  async read(): Promise<Readonly<Record<string, readonly string[]>>> {
    return this.value;
  }
  async write(members: Readonly<Record<string, readonly string[]>>): Promise<void> {
    this.value = { ...members };
  }
}

/** The mover wired to a REAL failures list, over a fleet the test changes: `where` is each live ferret's login. */
function wired(options: {
  moveFails: boolean;
  /** Only the ferret's own login is there: nobody can take it. */
  onlyA?: boolean;
  stops?: ConstructorParameters<typeof WardenAutoMoveService>[0]['stops'];
}) {
  const raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[] = [];
  const resolved: string[] = [];
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request, members) => void raised.push({ ref, request, members }),
    resolve: async ref => void resolved.push(ref),
  };
  const where = new Map<string, string>([['s1', 'claude-a-wrapper']]);
  const asked: MoveProposal[] = [];
  const failures = new AutoMoveFailures(
    new Members(),
    machine,
    {
      current: async id => (where.has(id) ? { agent: where.get(id)! } : undefined),
      candidate: async () => undefined,
    },
    () => '2026-11-06T09:00:00.000Z',
  );
  const stored = { value: undefined as unknown };
  const service = new WardenAutoMoveService({
    approvals: async (_id, from) => {
      const proposal = asked.find(proposal => proposal.from === from);
      return {
        open: proposal === undefined ? 0 : 1,
        rejected: false,
        ...(proposal === undefined
          ? {}
          : { approval: { askId: 'A1', at: new Date(NOW).toISOString(), from, trigger: proposal.trigger } }),
      };
    },
    facts: async () =>
      facts({
        runtimes: options.onlyA === true ? [runtime('claude-a')] : [runtime('claude-a'), runtime('claude-b')],
        credentials:
          options.onlyA === true
            ? [credential('claude-a-login')]
            : [credential('claude-a-login'), credential('claude-b-login')],
        tools: [tool('claude', true)],
      }),
    ...(options.stops === undefined ? {} : { stops: options.stops }),
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      if (options.moveFails) throw new Error('Ferrets refused: a job is running');
      where.set(sessionId, request.agent);
    },
    propose: async proposal => {
      asked.push(proposal);
      return 'raised';
    },
    resume: async () => undefined,
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async sessionId => where.get(sessionId),
    ledger: {
      read: async () => stored.value,
      write: async memory => {
        stored.value = memory;
      },
    },
    // The feature's own wiring: a ferret that waits or could not move goes on the one list.
    notifyOwner: async notice => {
      await failures.note(notice.sessionId, notice.subject, false, notice.facts);
    },
    emit: async () => undefined,
    journal: { record: () => undefined },
    failed: async (sessionId, detail, quiet) => {
      await failures.note(sessionId, detail, quiet);
    },
    settled: async () => await failures.reconcile(),
    waiting: async () => await failures.waiting(),
    unlist: async sessionId => await failures.forget(sessionId),
  });
  /** The owner approves what the Warden asked last: the move is made now, and a move that does not take is what gets listed. */
  const approve = async (mover: WardenAutoMoveService = service) => {
    const proposal = asked.at(-1);
    if (proposal === undefined) throw new Error('nothing was proposed');
    return await mover.approve(proposal, config, NOW, 'A1');
  };
  return { service, where, raised, resolved, approve };
}

describe('the ferrets the Warden could not move, from the auto-move service', () => {
  it('should list a ferret whose approved move did not take, on the one machine item', async () => {
    // Arrange
    const { service, raised, approve } = wired({ moveFails: true });
    await service.run({ fleet: [limited()], config, nowMs: NOW });

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).have.property('refused');
    const last = raised.at(-1)!;
    should(last.ref).equal(AUTO_MOVE_FAILED_REF);
    should(last.members).eql(['s1']);
    should(last.request.context).containEql('the move did not take: Ferrets refused: a job is running');
  });

  it('should drop it once the ferret was moved by someone else', async () => {
    // Arrange
    const { service, where, resolved, approve } = wired({ moveFails: true });
    await service.run({ fleet: [limited()], config, nowMs: NOW });
    await approve();
    resolved.length = 0;

    // Act: a person moved it; the limit is gone, so the next run finds nothing to move
    where.set('s1', 'claude-b-wrapper');
    await service.run({ fleet: [], config, nowMs: NOW + 60_000 });

    // Assert
    should(resolved).containEql(AUTO_MOVE_FAILED_REF);
  });

  it('should drop it once the ferret was stopped', async () => {
    // Arrange
    const { service, where, resolved, approve } = wired({ moveFails: true });
    await service.run({ fleet: [limited()], config, nowMs: NOW });
    await approve();
    resolved.length = 0;

    // Act
    where.delete('s1');
    await service.run({ fleet: [], config, nowMs: NOW + 60_000 });

    // Assert
    should(resolved).containEql(AUTO_MOVE_FAILED_REF);
  });

  it('should list nothing when the move took', async () => {
    // Arrange
    const { service, raised, approve } = wired({ moveFails: false });
    await service.run({ fleet: [limited()], config, nowMs: NOW });

    // Act
    const outcome = await approve();

    // Assert
    should(outcome).equal('moved');
    should(raised).eql([]);
  });

  it('should not say that a ferret whose move LANDED stays where it is, or could not switch logins', async () => {
    const raised: { ref: string; request: MachineRaise }[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
      resolve: async () => undefined,
    };
    const list = new AutoMoveFailures(
      new Members(),
      machine,
      { current: async () => ({ agent: 'claude-b-wrapper' }), candidate: async () => undefined },
      () => '2026-11-06T09:00:00.000Z',
    );

    await list.note('s1', 'Moved to claude-b-wrapper and was not handed its turn.', false, {
      kind: 'failed',
      landed: true,
    });

    const request = raised.at(-1)?.request;
    should(request?.title).containEql('was moved and has not started');
    should(request?.why).containEql('It was moved and stands on its new login now.');
    should((request?.title ?? '') + ' ' + (request?.why ?? '')).not.containEql('stays where it is');
    should(request?.title).not.containEql('could not switch');
  });

  it('should raise no item for a ferret that a person STOPPED after the move (it stands stopped when it would be listed)', async () => {
    const raised: { ref: string; request: MachineRaise }[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
      resolve: async () => undefined,
    };
    // A stopped ferret has no login it stands on: where it is answers nothing.
    const list = new AutoMoveFailures(
      new Members(),
      machine,
      { current: async () => undefined, candidate: async () => undefined },
      () => '2026-11-06T09:00:00.000Z',
    );

    await list.note('s1', 'Moved to claude-b-wrapper and was not handed its turn.', false, {
      kind: 'failed',
      landed: true,
    });

    should(raised).eql([]);
  });

  describe('a moved ferret that has not been handed its turn', () => {
    const world = (states: { current: { stateAt: string; idle?: boolean } }) => {
      const resolved: string[] = [];
      const machine: MachineAgendaPort = {
        raiseOrUpdate: async () => undefined,
        resolve: async ref => void resolved.push(ref),
      };
      const list = new AutoMoveFailures(
        new Members(),
        machine,
        {
          current: async () => ({ agent: 'claude-b-wrapper', ...states.current }),
          candidate: async () => undefined,
        },
        () => '2026-11-06T09:00:00.000Z',
      );
      return { resolved, list };
    };
    const landed = { kind: 'failed' as const, landed: true as const };
    const words = 'Moved to claude-b-wrapper and was not handed its turn.';

    it('should stay on the list through the whole launch (starting, working by itself, idle when the prompt is up): no turn was in any of it', async () => {
      const states = { current: { stateAt: '2026-11-06T08:59:00.000Z' } as { stateAt: string; idle?: boolean } };
      const { resolved, list } = world(states);
      await list.note('s1', words, false, landed);

      // It went to working by itself (the launch), then to idle when the prompt came up
      states.current = { stateAt: '2026-11-06T08:59:20.000Z' };
      await list.reconcile();
      states.current = { stateAt: '2026-11-06T08:59:40.000Z', idle: true };
      await list.reconcile();

      should(resolved).eql([]);
    });

    it('should leave the list when it works after that (it began a turn)', async () => {
      const states = { current: { stateAt: '2026-11-06T08:59:00.000Z' } as { stateAt: string; idle?: boolean } };
      const { resolved, list } = world(states);
      await list.note('s1', words, false, landed);
      states.current = { stateAt: '2026-11-06T08:59:40.000Z', idle: true };
      await list.reconcile();

      states.current = { stateAt: '2026-11-06T09:00:30.000Z' };
      await list.reconcile();

      should(resolved).containEql(AUTO_MOVE_FAILED_REF);
    });

    it('should leave the list after a quick turn that was over before anybody looked (idle again, a newer stamp)', async () => {
      const states = { current: { stateAt: '2026-11-06T08:59:00.000Z' } as { stateAt: string; idle?: boolean } };
      const { resolved, list } = world(states);
      await list.note('s1', words, false, landed);
      states.current = { stateAt: '2026-11-06T08:59:40.000Z', idle: true };
      await list.reconcile();

      states.current = { stateAt: '2026-11-06T09:00:30.000Z', idle: true };
      await list.reconcile();

      should(resolved).containEql(AUTO_MOVE_FAILED_REF);
    });

    it('should stay on the list while nothing at all changed', async () => {
      const states = {
        current: { stateAt: '2026-11-06T08:59:00.000Z', idle: true } as { stateAt: string; idle?: boolean },
      };
      const { resolved, list } = world(states);
      await list.note('s1', words, false, landed);

      await list.reconcile();
      await list.reconcile();

      should(resolved).eql([]);
    });
  });

  it('should say the same for several ferrets that were moved and have not started', async () => {
    const raised: { ref: string; request: MachineRaise }[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
      resolve: async () => undefined,
    };
    const list = new AutoMoveFailures(
      new Members(),
      machine,
      { current: async () => ({ agent: 'claude-b-wrapper' }), candidate: async () => undefined },
      () => '2026-11-06T09:00:00.000Z',
    );

    await list.note('s1', 'Moved to claude-b-wrapper and was not handed its turn.', false, {
      kind: 'failed',
      landed: true,
    });
    await list.note('s2', 'Moved to claude-b-wrapper and was not handed its turn.', false, {
      kind: 'failed',
      landed: true,
    });

    should(raised.at(-1)?.request.title).containEql('2 ferrets were moved and have not started');
  });

  it('should drop a ferret from the list once the owner is asked to approve its move, and close the item when it was the last', async () => {
    // Arrange
    const closed: string[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async () => undefined,
      resolve: async ref => void closed.push(ref),
    };
    const members = new Members();
    const list = new AutoMoveFailures(
      members,
      machine,
      { current: async () => ({ agent: 'claude-a-wrapper' }), candidate: async () => undefined },
      () => '2026-11-06T09:00:00.000Z',
    );
    await list.note('s1', 'Not moved: the logins could not be read.');
    await list.note('s2', 'Not moved: the logins could not be read.');

    // Act
    await list.forget('s1');
    const afterFirst = Object.keys(members.value);
    await list.forget('s2');
    await list.forget('never-listed');

    // Assert
    should(afterFirst).eql(['s2']);
    should(members.value).eql({});
    should(closed).eql([AUTO_MOVE_FAILED_REF]);
  });

  it('should list nothing while a move is only proposed: nothing was tried', async () => {
    // Arrange
    const { service, raised } = wired({ moveFails: true });

    // Act
    await service.run({ fleet: [limited()], config, nowMs: NOW });

    // Assert
    should(raised).eql([]);
  });

  it('should keep working when the list itself fails: an approval never throws over it', async () => {
    // Arrange
    const { service, approve } = wired({ moveFails: true });
    const broken = new WardenAutoMoveService({
      ...(service as unknown as { ports: ConstructorParameters<typeof WardenAutoMoveService>[0] }).ports,
      failed: async () => {
        throw new Error('agenda down');
      },
      settled: async () => {
        throw new Error('agenda down');
      },
    });
    await service.run({ fleet: [limited()], config, nowMs: NOW });

    // Act
    const approved = approve(broken);
    const swept = broken.run({ fleet: [limited()], config, nowMs: NOW + 60_000 });

    // Assert
    await should(approved).be.fulfilled();
    await should(swept).be.fulfilled();
  });

  describe('moves between logins switched off: the list of ferrets that wait at a limit', () => {
    const offConfig = enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: false } });
    const HOUR = 60 * 60_000;
    const MINUTE = 60_000;
    const at = (status: string, resetAt?: number, id = 's1') => {
      const view = session({
        id,
        status: status as never,
        ...(resetAt === undefined ? {} : { state: { quota: { resetAt } } as never }),
      });
      return {
        ...view,
        config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' },
      };
    };
    const FAR = Date.parse('2099-01-01');
    const distinct = (raised: readonly { members: readonly string[] | undefined }[]) => [
      ...new Set(raised.map(each => (each.members ?? []).join(','))),
    ];

    it('should take a ferret off the list at the first look that reads it at work again, and close the item with the last', async () => {
      // Arrange: it waits at a limit far away, and is listed
      const { service, raised, resolved } = wired({ moveFails: false });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });
      should(raised.at(-1)?.members?.[0]).startWith('s1#');
      should(resolved).have.length(0);

      // Act: a person set it going again; it works, on the same login, with the limit still far away
      await service.run({ fleet: [at('running')], config: offConfig, nowMs: NOW + 5 * MINUTE });

      // Assert
      should(resolved).containEql(AUTO_MOVE_FAILED_REF);
    });

    it.each([
      ['with a reset time known', FAR],
      ['with no reset time known', undefined],
    ])(
      'should take a ferret off the list when moves are switched ON and the first look finds it at work, %s',
      async (_name, reset) => {
        const { service, resolved } = wired({ moveFails: false });
        await service.run({ fleet: [at('rate_limited', reset)], config: offConfig, nowMs: NOW });
        should(resolved).have.length(0);

        // Act: moves are switched on; a person had set the ferret going, so at the first look it works
        await service.run({ fleet: [at('running')], config, nowMs: NOW + 2 * MINUTE });

        // Assert: the list does not wait for a reset that may be hours away
        should(resolved).containEql(AUTO_MOVE_FAILED_REF);
      },
    );

    it('should keep a ferret that still stands at its limit on the list over looks with moves ON, when nobody can take it and the ladder has no stop', async () => {
      const { service, raised, resolved } = wired({ moveFails: false, onlyA: true });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });

      // Act: moves are switched on; it stands at its limit for three looks and no login can take it
      for (let look = 1; look <= 3; look++)
        await service.run({ fleet: [at('rate_limited', FAR)], config, nowMs: NOW + look * 5 * MINUTE });

      // Assert: still listed, and no new member came for it
      should(resolved).have.length(0);
      should(distinct(raised)).have.length(1);
    });

    it('should keep a ferret on the list while it stands at the limit, and while a look could not read it', async () => {
      const { service, raised, resolved } = wired({ moveFails: false });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW + 5 * MINUTE });

      // Act: the next look has no reading of it at all
      await service.run({ fleet: [], config: offConfig, nowMs: NOW + 10 * MINUTE });

      // Assert
      should(resolved).have.length(0);
      should(distinct(raised)).have.length(1);
    });

    it('should not bring back a line the owner closed: the one episode is kept, with no reset time and with a reading that moves', async () => {
      const none = wired({ moveFails: false });
      for (let hour = 0; hour < 3; hour++)
        await none.service.run({ fleet: [at('rate_limited')], config: offConfig, nowMs: NOW + hour * HOUR });
      const moving = wired({ moveFails: false });
      for (let look = 0; look < 3; look++)
        await moving.service.run({
          fleet: [at('rate_limited', FAR + look * MINUTE)],
          config: offConfig,
          nowMs: NOW + look * MINUTE,
        });

      // The members a raise carries name the member the owner closes: the same ferret at the same limit is the same member every time
      should(distinct(none.raised)).have.length(1);
      should(distinct(moving.raised)).have.length(1);
      should(none.raised.length).be.above(0);
    });

    it('should tell again of a NEW limit of the same ferret: it worked in between', async () => {
      const { service, raised } = wired({ moveFails: false });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });
      await service.run({ fleet: [at('running')], config: offConfig, nowMs: NOW + HOUR });
      const before = raised.length;

      await service.run({ fleet: [at('rate_limited', FAR + 1000 * HOUR)], config: offConfig, nowMs: NOW + 2 * HOUR });

      should(raised.length).be.above(before);
      should(distinct(raised)).have.length(2);
    });

    it('should leave the list when moves are switched on again and the ladder has the stop of a ferret nobody can take', async () => {
      const reports: string[] = [];
      const { service, raised, resolved } = wired({
        moveFails: false,
        onlyA: true,
        stops: {
          report: async stop => {
            reports.push(stop.key);
            return { id: reports.length };
          },
          settle: async () => undefined,
        },
      });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });
      should(raised.at(-1)?.members?.[0]).startWith('s1#');

      // Act: moves are switched on, and no other login can take it
      await service.run({ fleet: [at('rate_limited', FAR)], config, nowMs: NOW + 5 * MINUTE });

      // Assert: the ladder says it; the list does not say it twice
      should(reports).have.length(1);
      should(resolved).containEql(AUTO_MOVE_FAILED_REF);
    });

    it('should take the stop of a ferret away from the ladder in the look that lists it, when moves were switched off after it', async () => {
      const reported: string[] = [];
      const settled: string[] = [];
      const { service } = wired({
        moveFails: false,
        onlyA: true,
        stops: {
          report: async stop => {
            reported.push(stop.key);
            return { id: reported.length };
          },
          settle: async key => void settled.push(key),
        },
      });
      await service.run({ fleet: [at('rate_limited', FAR)], config, nowMs: NOW });
      should(reported).have.length(1);
      should(settled).have.length(0);

      // Act: moves are switched off; the ferret still stands at its limit
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW + 5 * MINUTE });

      // Assert: the ladder's stop is over in that very look, so the owner does not read the same ferret in two places
      should(settled).eql(reported);
    });

    it('should close the list when the Warden is switched off altogether', async () => {
      const { service, resolved } = wired({ moveFails: false });
      await service.run({ fleet: [at('rate_limited', FAR)], config: offConfig, nowMs: NOW });

      await service.run({
        fleet: [at('rate_limited', FAR)],
        config: { ...offConfig, enabled: false },
        nowMs: NOW + 5 * MINUTE,
      });

      should(resolved).containEql(AUTO_MOVE_FAILED_REF);
    });
  });
});
