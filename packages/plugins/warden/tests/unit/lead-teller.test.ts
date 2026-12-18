import { describe, it } from 'bun:test';
import should from 'should';
import {
  LEAD_TOLD_RETENTION_MS,
  parseLeadToldMemory,
  pruneLeadTold,
  sendToLead,
  type LeadCause,
  type LeadRequest,
  type LeadToldMemory,
  type WardenLeadTellerPorts,
  WardenLeadTeller,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

const NOW = Date.parse('2026-12-18T18:00:00.000Z');

type Spec = {
  readonly id: string;
  readonly parent?: string;
  readonly status?: 'running' | 'stopped' | 'completed' | 'failed';
  readonly mode?: 'auto' | 'interactive';
  readonly teammate?: string;
};

const view = (spec: Spec): WardenSessionView => {
  const base = session({ id: spec.id, status: spec.status ?? 'running', mode: spec.mode ?? 'auto' });
  return {
    ...base,
    config: {
      ...base.config,
      ...(spec.parent === undefined ? {} : { parent: spec.parent }),
      ...(spec.teammate === undefined ? {} : { teammate: spec.teammate }),
    },
  };
};

const DEATH: LeadCause = {
  kind: 'died',
  dying: 'died because the agent crashed (exit 2)',
  diedAt: '2026-12-18T17:50:00.000Z',
  outcome: { status: 'left', why: { code: 'hourly_cap', times: 3, cap: 3 } },
};

const request = (overrides: Partial<LeadRequest> = {}): LeadRequest => ({
  sessionId: 'child',
  cause: DEATH,
  causeKey: 'child@2026-12-18T17:50:00.000Z',
  ...overrides,
});

/** A teller over fakes for every port, and what each one saw. */
function harness(
  fleet: readonly WardenSessionView[],
  options: {
    readonly nudgeFails?: boolean;
    readonly ownerWrite?: 'created' | 'unchanged' | 'rejected';
    readonly readFails?: boolean;
    readonly writeFails?: boolean;
    readonly fleetFails?: boolean;
    readonly memory?: unknown;
  } = {},
) {
  const nudges: { lead: string; message: string }[] = [];
  const notes: { sessionId: string; sourceRef: string; subject: string; why: string; ping?: true }[] = [];
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  let stored: unknown = options.memory;
  let now = NOW;
  let live = fleet;
  const ports: WardenLeadTellerPorts = {
    fleet: async () => {
      if (options.fleetFails === true) throw new Error('fleet unreadable');
      return live;
    },
    nudge: async (lead, message) => {
      if (options.nudgeFails === true) throw new Error('typing refused');
      nudges.push({ lead, message });
    },
    noteOwner: async notice => {
      notes.push(notice);
      return options.ownerWrite ?? 'created';
    },
    memory: {
      read: async () => {
        if (options.readFails === true) throw new Error('state damaged');
        return stored;
      },
      write: async (memory: LeadToldMemory) => {
        if (options.writeFails === true) throw new Error('disk full');
        stored = memory;
      },
    },
    journal: { record: (type, data) => journal.push({ type, data }) },
    nowMs: () => now,
  };
  return {
    teller: new WardenLeadTeller(ports),
    nudges,
    notes,
    journal,
    stored: () => stored as LeadToldMemory,
    advance: (ms: number) => {
      now += ms;
    },
    setFleet: (next: readonly WardenSessionView[]) => {
      live = next;
    },
  };
}

const journalled = (h: ReturnType<typeof harness>, type: string) => h.journal.filter(entry => entry.type === type);

describe('who is told', () => {
  it('should tell the live autonomous lead, once, with the owner left out of it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('lead');
    should(h.nudges).have.length(1);
    should(h.nudges[0]?.lead).equal('boss');
    should(h.nudges[0]?.message).containEql('Warden notice about your ferret child (child)');
    should(h.nudges[0]?.message).containEql('`fy resume child`');
    should(h.notes).have.length(0);
    should(journalled(h, 'fleet.warden_lead_told')[0]?.data).eql({
      sessionId: 'child',
      lead: 'boss',
      anomalyKind: 'lead_died',
    });
  });

  it('should name the ferret as its lead knows it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', teammate: 'wren' }), view({ id: 'boss' })]);

    // Act
    await h.teller.tell(request());

    // Assert
    should(h.nudges[0]?.message).containEql('your ferret wren (child)');
  });

  it('should give the owner a quiet notice when the ferret is top-level, and never a buzz', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('owner');
    should(h.nudges).have.length(0);
    should(h.notes).have.length(1);
    should(h.notes[0]?.sessionId).equal('child');
    should(h.notes[0]?.sourceRef).startWith('warden-lead-report.died.');
    should(h.notes[0]?.why).containEql('`fy resume child`');
    should(h.notes[0]).not.have.property('ping');
    should(journalled(h, 'fleet.warden_lead_owner_noted')).have.length(1);
  });

  it('should never type into an interactive ferret: its lead is the owner', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'chat' }), view({ id: 'chat', mode: 'interactive' })]);

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('owner');
    should(h.nudges).have.length(0);
    should(h.notes).have.length(1);
  });

  it('should tell the next lead up the line when the nearest one has finished', async () => {
    // Arrange
    const h = harness([
      view({ id: 'child', parent: 'boss' }),
      view({ id: 'boss', parent: 'top', status: 'stopped' }),
      view({ id: 'top' }),
    ]);

    // Act
    await h.teller.tell(request());

    // Assert
    should(h.nudges.map(sent => sent.lead)).eql(['top']);
  });

  it('should say the id when the fleet does not know the ferret', async () => {
    // Arrange
    const h = harness([]);

    // Act
    await h.teller.tell(request({ sessionId: 'ghost', causeKey: 'ghost@1' }));

    // Assert
    should(h.notes[0]?.subject).containEql('ghost');
  });
});

describe('never a flood', () => {
  it('should tell the same cause once however many sweeps see it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);

    // Act
    const outcomes = [];
    for (let sweep = 0; sweep < 6; sweep += 1) outcomes.push(await h.teller.tell(request()));

    // Assert
    should(outcomes).eql(['lead', 'already', 'already', 'already', 'already', 'already']);
    should(h.nudges).have.length(1);
  });

  it('should tell a new death (a new cause key) again, and a different kind of cause too', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    const rejected: LeadCause = {
      kind: 'move_rejected',
      from: 'a',
      to: 'b',
      because: 'a hit its usage limit',
      why: { code: 'not_allowed' },
    };

    // Act
    await h.teller.tell(request());
    await h.teller.tell(request({ causeKey: 'child@2026-12-18T17:55:00.000Z' }));
    await h.teller.tell(request({ cause: rejected, causeKey: 'a->b' }));

    // Assert
    should(h.nudges).have.length(3);
  });

  it('should tell one cause once even when two paths tell it at the same moment', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);

    // Act
    const outcomes = await Promise.all([h.teller.tell(request()), h.teller.tell(request())]);

    // Assert
    should(outcomes.toSorted()).eql(['already', 'lead']);
    should(h.nudges).have.length(1);
  });

  it('should tell the owner once, however many sweeps see a ferret nobody leads', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    for (let sweep = 0; sweep < 4; sweep += 1) await h.teller.tell(request());

    // Assert
    should(h.notes).have.length(1);
  });

  it('should tell the next lead once when the lead it told has finished since', async () => {
    // Arrange
    const h = harness([
      view({ id: 'child', parent: 'boss', status: 'failed' }),
      view({ id: 'boss', parent: 'top' }),
      view({ id: 'top' }),
    ]);
    await h.teller.tell(request());

    // Act: the lead finishes; the same cause is seen again and again.
    h.setFleet([
      view({ id: 'child', parent: 'boss', status: 'failed' }),
      view({ id: 'boss', parent: 'top', status: 'stopped' }),
      view({ id: 'top' }),
    ]);
    const second = await h.teller.tell(request());
    const third = await h.teller.tell(request());

    // Assert
    should([second, third]).eql(['lead', 'already']);
    should(h.nudges.map(sent => sent.lead)).eql(['boss', 'top']);
  });

  it('should tell the owner once when the lead it told is gone from the records', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    await h.teller.tell(request());

    // Act
    h.setFleet([view({ id: 'child', parent: 'boss', status: 'failed' })]);
    const second = await h.teller.tell(request());
    const third = await h.teller.tell(request());

    // Assert
    should([second, third]).eql(['owner', 'already']);
    should(h.notes).have.length(1);
  });

  it('should forget a told cause after a day, like a refusal, and tell a recurrence again', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    await h.teller.tell(request());

    // Act
    h.advance(LEAD_TOLD_RETENTION_MS - 60_000);
    const within = await h.teller.tell(request());
    h.advance(120_000);
    const after = await h.teller.tell(request());

    // Assert
    should([within, after]).eql(['already', 'lead']);
    should(h.nudges).have.length(2);
  });
});

describe('a message that cannot be typed', () => {
  it('should be journalled once, fall back to the owner’s quiet list, and never be retried', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })], {
      nudgeFails: true,
    });

    // Act
    const outcomes = [];
    for (let sweep = 0; sweep < 5; sweep += 1) outcomes.push(await h.teller.tell(request()));

    // Assert
    should(outcomes).eql(['owner', 'already', 'already', 'already', 'already']);
    should(journalled(h, 'fleet.warden_lead_unreached')).have.length(1);
    should(journalled(h, 'fleet.warden_lead_unreached')[0]?.data).eql({
      sessionId: 'child',
      lead: 'boss',
      anomalyKind: 'lead_died',
    });
    should(h.notes).have.length(1);
  });

  it('should be journalled once and left alone when the owner’s notice is refused too', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })], { ownerWrite: 'rejected' });

    // Act
    const outcomes = [];
    for (let sweep = 0; sweep < 4; sweep += 1) outcomes.push(await h.teller.tell(request()));

    // Assert
    should(outcomes).eql(['unsent', 'already', 'already', 'already']);
    should(journalled(h, 'fleet.warden_lead_unsent')).have.length(1);
    should(h.notes).have.length(1);
  });

  it('should treat a notice that is already open as told', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })], { ownerWrite: 'unchanged' });

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('owner');
  });

  it('should tell no owner when the cause says Logins already lists it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    const first = await h.teller.tell(request({ ownerFallback: false }));
    const second = await h.teller.tell(request({ ownerFallback: false }));

    // Assert
    should([first, second]).eql(['unsent', 'already']);
    should(h.notes).have.length(0);
    should(h.nudges).have.length(0);
  });

  it('should send nothing when the memory of what was told cannot be read, and say so', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { readFails: true });

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('unsent');
    should(h.nudges).have.length(0);
    should(journalled(h, 'fleet.warden_lead_unsent')[0]?.data).containEql({ sessionId: 'child' });
  });

  it('should send nothing when the fleet cannot be read, and say so', async () => {
    // Arrange
    const h = harness([], { fleetFails: true });

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('unsent');
    should(h.nudges).have.length(0);
    should(journalled(h, 'fleet.warden_lead_unsent')).have.length(1);
  });

  it('should still count the lead as told when the memory cannot be written, and say so', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { writeFails: true });

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('lead');
    should(h.nudges).have.length(1);
    should(journalled(h, 'fleet.warden_lead_unsent')[0]?.data).containEql({ why: 'remember' });
  });
});

describe('the memory of what was told', () => {
  it('should read nothing for anything that is not a record of told causes', () => {
    should(parseLeadToldMemory(undefined)).eql({});
    should(parseLeadToldMemory('x')).eql({});
    should(parseLeadToldMemory([])).eql({});
    should(
      parseLeadToldMemory({
        ok: { at: '2026-12-18T17:00:00.000Z', to: 'lead', lead: 'boss' },
        noLead: { at: '2026-12-18T17:00:00.000Z', to: 'owner' },
        badTo: { at: '2026-12-18T17:00:00.000Z', to: 'nobody' },
        badAt: { at: 7, to: 'owner' },
        notRecord: 3,
        nothing: null,
      }),
    ).eql({
      ok: { at: '2026-12-18T17:00:00.000Z', to: 'lead', lead: 'boss' },
      noLead: { at: '2026-12-18T17:00:00.000Z', to: 'owner' },
    });
  });

  it('should drop what was told more than a day ago, and what has no readable time', () => {
    // Arrange
    const memory: LeadToldMemory = {
      fresh: { at: new Date(NOW - 3_600_000).toISOString(), to: 'owner' },
      old: { at: new Date(NOW - LEAD_TOLD_RETENTION_MS - 1).toISOString(), to: 'owner' },
      odd: { at: 'not a time', to: 'owner' },
    };

    // Act, Assert
    should(Object.keys(pruneLeadTold(memory, NOW))).eql(['fresh']);
  });

  it('should tolerate a damaged memory by telling afresh', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { memory: 'garbage' });

    // Act
    const outcome = await h.teller.tell(request());

    // Assert
    should(outcome).equal('lead');
  });
});

describe('the one send path', () => {
  it('should type the message and journal who was told', async () => {
    // Arrange
    const sent: string[][] = [];
    const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];

    // Act
    const told = await sendToLead(
      {
        nudge: async (lead, message) => void sent.push([lead, message]),
        journal: { record: (t, d) => journal.push({ type: t, data: d }) },
      },
      { sessionId: 'child', lead: 'boss', message: 'hello', anomalyKind: 'input_stuck' },
    );

    // Assert
    should(told).be.true();
    should(sent).eql([['boss', 'hello']]);
    should(journal).eql([
      { type: 'fleet.warden_lead_told', data: { sessionId: 'child', lead: 'boss', anomalyKind: 'input_stuck' } },
    ]);
  });

  it('should journal a message that could not be typed and say so', async () => {
    // Arrange
    const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];

    // Act
    const told = await sendToLead(
      {
        nudge: async () => {
          throw new Error('refused');
        },
        journal: { record: (t, d) => journal.push({ type: t, data: d }) },
      },
      { sessionId: 'child', lead: 'boss', message: 'hello', anomalyKind: 'inbox_stuck' },
    );

    // Assert
    should(told).be.false();
    should(journal).eql([
      { type: 'fleet.warden_lead_unreached', data: { sessionId: 'child', lead: 'boss', anomalyKind: 'inbox_stuck' } },
    ]);
  });
});
