import { NETWORKS, offlineGate } from '../support/offline.ts';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { NO_LEAD_TAIL } from '../../daemon/lib/index.ts';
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
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { statusOf } from '../../daemon/fleet.ts';
import { session } from './sweep-harness.ts';

const NOW = Date.parse('2026-12-18T18:00:00.000Z');

type Spec = {
  readonly id: string;
  readonly parent?: string;
  readonly status?: WardenSessionView['state']['status'];
  readonly mode?: 'auto' | 'interactive';
  readonly teammate?: string;
};

const view = (spec: Spec): WardenSessionView => {
  const base = session({
    id: spec.id,
    status: spec.status ?? (spec.id === 'child' ? 'failed' : 'running'),
    mode: spec.mode ?? 'auto',
  });
  return {
    ...base,
    config: {
      ...base.config,
      agent: 'a',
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

/** The death cause, at another instant. */
const diedAt = (at: string): LeadCause => ({
  kind: 'died',
  dying: 'died because the agent crashed (exit 2)',
  diedAt: at,
  outcome: { status: 'left', why: { code: 'hourly_cap', times: 3, cap: 3 } },
});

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
    /** The send is refused at the call because the internet went (an OfflineRefusedError). */
    readonly nudgeRefusedOffline?: boolean;
    readonly ownerWrite?: 'created' | 'unchanged' | 'rejected';
    readonly readFails?: boolean;
    readonly writeFails?: boolean;
    readonly fleetFails?: boolean;
    readonly memory?: unknown;
    readonly mask?: (text: string) => Promise<string>;
  } = {},
) {
  const nudges: { lead: string; message: string }[] = [];
  const notes: { sessionId: string; sourceRef: string; subject: string; why: string; ping?: true }[] = [];
  const journal: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  let stored: unknown = options.memory;
  let now = NOW;
  let live = fleet;
  const ports: WardenLeadTellerPorts = {
    mask: options.mask ?? (async text => text),
    fleet: async () => {
      if (options.fleetFails === true) throw new Error('fleet unreadable');
      return live;
    },
    nudge: async (lead, message) => {
      if (options.nudgeRefusedOffline === true) throw new OfflineRefusedError();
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
  const teller = new WardenLeadTeller(ports);
  return {
    teller,
    tell: async (request: LeadRequest) => {
      const outcome = await teller.tell(request);
      if (outcome !== 'pending') return outcome;
      await teller.reconcile();
      return (
        Object.values(parseLeadToldMemory(stored)).find(
          record => record.payload?.sessionId === request.sessionId && record.pending !== true,
        )?.to ?? 'unsent'
      );
    },
    ports,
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
    const outcome = await h.tell(request());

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
    await h.tell(request());

    // Assert
    should(h.nudges[0]?.message).containEql('your ferret wren (child)');
  });

  it('should give the owner a quiet notice when the ferret is top-level, and never a buzz', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    const outcome = await h.tell(request());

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

  it('should tell a lead the owner chats with as any other, and never the owner beside it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'chat' }), view({ id: 'chat', mode: 'interactive' })]);

    // Act
    const outcome = await h.tell(request());

    // Assert
    should(outcome).equal('lead');
    should(h.nudges.map(each => each.lead)).eql(['chat']);
    should(h.notes).have.length(0);
  });

  it('should tell a silent ferret as a plain notice that is not tracked to resolution, and carry no sender', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'running' })]);
    const silent: LeadCause = { kind: 'unanswered', stopped: false };

    // Act
    const outcome = await h.tell(request({ cause: silent, causeKey: 'child@silent' }));

    // Assert
    should(outcome).equal('owner');
    should(h.notes).have.length(1);
    should(h.notes[0]?.sourceRef).startWith('warden-lead-report.unanswered.');
    const record = Object.values(h.stored())[0]?.payload;
    should(record?.anomalyKind).equal('lead_unanswered');
    should(record?.unresolved).equal(false);
    should(record).not.have.property('from');
  });

  it('should tell a finished ferret the done check stopped to its live lead once, as a plain notice with no sender', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'stopped' }), view({ id: 'boss' })]);
    const finished: LeadCause = { kind: 'finished', fact: 'its task is closed' };

    // Act
    const first = await h.tell(request({ cause: finished, causeKey: 'finished:L1:F2:review' }));
    const again = await h.tell(request({ cause: finished, causeKey: 'finished:L1:F2:review' }));

    // Assert
    should(first).equal('lead');
    should(again).equal('already');
    should(h.nudges).have.length(1);
    should(h.nudges[0]?.message).containEql('looked done (its task is closed)');
    const record = Object.values(h.stored())[0]?.payload;
    should(record?.anomalyKind).equal('lead_finished');
    should(record?.unresolved).equal(false);
    should(record).not.have.property('from');
  });

  it('should tell a standing prompt to the lead as a plain notice that is not tracked to resolution', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
    const stuck: LeadCause = { kind: 'prompt_stuck', why: { code: 'standing' } };

    // Act
    const outcome = await h.tell(request({ cause: stuck, causeKey: 'prompt:aaaaaaaaaaaaaaaa' }));
    const again = await h.tell(request({ cause: stuck, causeKey: 'prompt:aaaaaaaaaaaaaaaa' }));

    // Assert
    should(outcome).equal('lead');
    should(again).equal('already');
    should(h.nudges.map(sent => sent.lead)).eql(['boss']);
    const record = Object.values(h.stored())[0]?.payload;
    should(record?.anomalyKind).equal('lead_prompt_stuck');
    should(record?.unresolved).equal(false);
    should(record).not.have.property('from');
  });

  describe('a survivor of a stop is for the lead only', () => {
    const survivor = (why: Extract<LeadCause, { kind: 'stop_unfinished' }>['why']): LeadCause => ({
      kind: 'stop_unfinished',
      why,
    });
    const failed = survivor({ code: 'failed', reason: 'the harness is unavailable' });

    it('should never reach the owner when nobody leads the ferret: it stays pending, not tracked to resolution, with no sender', async () => {
      // Arrange
      const h = harness([view({ id: 'child', status: 'running' })]);

      // Act
      const outcome = await h.tell(request({ cause: failed, causeKey: 'child@survivor' }));

      // Assert
      should(outcome).equal('unsent');
      should(h.notes).have.length(0);
      const record = Object.values(h.stored())[0];
      should(record?.pending).equal(true);
      should(record?.payload?.anomalyKind).equal('lead_stop_unfinished');
      should(record?.payload?.unresolved).equal(false);
      should(record?.payload).not.have.property('from');
    });

    it('should never reach the owner when the live lead refuses the notice', async () => {
      // Arrange
      const h = harness([view({ id: 'child', parent: 'boss', status: 'running' }), view({ id: 'boss' })], {
        nudgeFails: true,
      });

      // Act
      const outcome = await h.tell(request({ cause: failed, causeKey: 'child@survivor' }));

      // Assert
      should(outcome).equal('unsent');
      should(h.notes).have.length(0);
      should(Object.values(h.stored())[0]?.pending).equal(true);
    });

    for (const why of [
      { code: 'held', reason: 'someone is on it' },
      { code: 'survived', reason: 'its pane is still open', ended: false },
    ] as const)
      it(`should keep a ${why.code} stop for the lead alone, never the owner's agenda`, async () => {
        // Arrange
        const h = harness([view({ id: 'child', status: 'running' })]);

        // Act
        await h.teller.tell(request({ cause: survivor(why), causeKey: `child@${why.code}` }));

        // Assert
        should(h.notes).have.length(0);
      });
  });

  describe('a survivor of a stop goes only while the Warden is on, read as the last step before the mailbox call', () => {
    const survivor: LeadCause = {
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the harness is unavailable' },
    };
    const withLead = () => [view({ id: 'child', parent: 'boss', status: 'running' }), view({ id: 'boss' })];

    it('should deliver it when the Warden is on', async () => {
      // Arrange
      const h = harness(withLead());
      h.ports.wardenOn = async () => true;

      // Act
      const outcome = await h.tell(request({ cause: survivor, causeKey: 'child@s' }));

      // Assert
      should(outcome).equal('lead');
      should(h.nudges).have.length(1);
    });

    it('should leave the row pending and send nothing while the Warden is off at planning', async () => {
      // Arrange
      const h = harness(withLead());
      h.ports.wardenOn = async () => false;

      // Act
      await h.teller.tell(request({ cause: survivor, causeKey: 'child@s' }));
      await h.teller.reconcile();

      // Assert
      should(h.nudges).have.length(0);
      should(h.notes).have.length(0);
      should(Object.values(h.stored())[0]?.pending).equal(true);
    });

    it('should send nothing when the Warden is switched off while the notice is being masked, and keep the row pending with no try spent', async () => {
      // Arrange
      let on = true;
      let release: () => void = () => undefined;
      const gate = new Promise<void>(resolve => (release = resolve));
      let paused = false;
      let seen = 0;
      let hold: () => void = () => undefined;
      const reached = new Promise<void>(resolve => (hold = resolve));
      const h = harness(withLead(), {
        // The notice text itself is masked inside the delivery, after the row was persisted and before the mailbox call.
        mask: async text => {
          if (text.includes('Warden notice')) seen += 1;
          if (!paused && seen === 2) {
            paused = true;
            hold();
            await gate;
          }
          return text;
        },
      });
      h.ports.wardenOn = async () => on;

      // Act
      const told = h.tell(request({ cause: survivor, causeKey: 'child@s' }));
      await reached;
      on = false;
      release();
      await told;
      await h.teller.reconcile();

      // Assert
      should(h.nudges).have.length(0);
      should(h.notes).have.length(0);
      const record = Object.values(h.stored())[0];
      should(record?.pending).equal(true);
      should(record).not.have.property('tries');
    });

    it('should deliver the waiting row once the Warden is on again', async () => {
      // Arrange
      let on = false;
      const h = harness(withLead());
      h.ports.wardenOn = async () => on;
      await h.teller.tell(request({ cause: survivor, causeKey: 'child@s' }));

      // Act
      on = true;
      h.advance(10 * 60_000);
      await h.teller.reconcile();

      // Assert
      should(h.nudges).have.length(1);
    });
  });

  it('should tell a slow start to the lead as a plain notice, and never reach the owner when nobody leads', async () => {
    // Arrange
    const led = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
    const alone = harness([view({ id: 'child' })]);
    const slow: LeadCause = { kind: 'slow_start', startingMin: 8, asOf: '2026-12-22T08:08:00.000Z' };

    // Act
    const outcome = await led.tell(request({ cause: slow, causeKey: 'starting:child@2026-12-22T08:00:00.000Z' }));
    await alone.teller.tell(request({ cause: slow, causeKey: 'starting:child@2026-12-22T08:00:00.000Z' }));

    // Assert
    should(outcome).equal('lead');
    should(led.nudges.map(sent => sent.lead)).eql(['boss']);
    const record = Object.values(led.stored())[0]?.payload;
    should(record?.anomalyKind).equal('lead_slow_start');
    should(record?.unresolved).equal(false);
    should(alone.notes).have.length(0);
  });

  describe('a standing prompt is for the lead only', () => {
    const stuck: LeadCause = { kind: 'prompt_stuck', why: { code: 'standing' } };
    const standing = (episode = '1') => request({ cause: stuck, causeKey: `prompt:aaaaaaaaaaaaaaaa:${episode}` });
    const SWEEP = 5 * 60_000;

    it('should never reach the owner when nobody leads the ferret: it stays pending and is tried at a bounded pace', async () => {
      // Arrange
      const h = harness([view({ id: 'child' })]);

      // Act
      await h.teller.tell(standing());
      await h.teller.reconcile();
      await h.teller.reconcile(); // too soon: not tried again
      const early = Object.values(h.stored())[0];
      h.advance(SWEEP);
      await h.teller.reconcile();
      const later = Object.values(h.stored())[0];

      // Assert
      should(h.notes).have.length(0);
      should(early).containDeep({ pending: true, tries: 1 });
      should(later).containDeep({ pending: true, tries: 2 });
    });

    it('should keep it pending when the send fails, and deliver it once a lead is there', async () => {
      // Arrange
      const failing = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { nudgeFails: true });
      const ok = harness([view({ id: 'child' })]);

      // Act
      await failing.teller.tell(standing());
      await failing.teller.reconcile();
      await ok.teller.tell(standing());
      await ok.teller.reconcile();
      ok.setFleet([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
      ok.advance(SWEEP);
      await ok.teller.reconcile();

      // Assert
      should(failing.notes).have.length(0);
      should(Object.values(failing.stored())[0]).containDeep({ pending: true, tries: 1 });
      should(ok.notes).have.length(0);
      should(ok.nudges.map(sent => sent.lead)).eql(['boss']);
      should(Object.values(ok.stored())[0]?.pending).be.undefined();
    });

    it('should give up after a bounded number of tries, record it as unheard, and still never reach the owner', async () => {
      // Arrange
      const h = harness([view({ id: 'child' })]);

      // Act
      await h.teller.tell(standing());
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await h.teller.reconcile();
        h.advance(SWEEP);
      }

      // Assert
      should(h.notes).have.length(0);
      should(journalled(h, 'fleet.warden_lead_unheard')).have.length(1);
      const record = Object.values(h.stored())[0];
      should(record?.pending).be.undefined();
      should(record?.payload?.unresolved).equal(false);
      should(await h.teller.tell(standing())).equal('already');
    });

    it('should respect the pace and the cap after a restart between the send and its settlement', async () => {
      // Arrange: the settlement write after the send is lost (a crash); the attempt was written first.
      const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
      const real = h.ports.memory.write;
      let writes = 0;
      h.ports.memory.write = async memory => {
        writes += 1;
        if (writes >= 3) throw new Error('crash');
        await real(memory);
      };
      await h.teller.tell(standing());
      await h.teller.reconcile();
      const sentBefore = h.nudges.length;
      const row = Object.values(h.stored())[0];

      // Act: a restarted teller over the same memory
      h.ports.memory.write = real;
      const restarted = new WardenLeadTeller(h.ports);
      await restarted.reconcile();
      const tooSoon = h.nudges.length;
      h.advance(SWEEP);
      await restarted.reconcile();

      // Assert: the attempt was counted before the send, so the restart waits out the pace, and the next one is attempt 2
      should(sentBefore).equal(1);
      should(row).containDeep({ pending: true, tries: 1 });
      should(tooSoon).equal(1);
      should(h.nudges).have.length(2);
    });

    it('should give up at the cap after a restart without sending again', async () => {
      // Arrange: a row that already used every try before the restart
      const first = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
      await first.teller.tell(standing());
      const [key, record] = Object.entries(first.stored())[0] ?? [];
      const exhausted = {
        [key ?? '']: {
          ...record,
          to: 'lead',
          lead: 'boss',
          pending: true,
          tries: 6,
          last: new Date(NOW - 99 * SWEEP).toISOString(),
        },
      };
      const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { memory: exhausted });

      // Act
      await h.teller.reconcile();

      // Assert
      should(h.nudges).have.length(0);
      should(h.notes).have.length(0);
      should(journalled(h, 'fleet.warden_lead_unheard')).have.length(1);
      should(Object.values(h.stored())[0]?.pending).be.undefined();
    });

    it('should leave a pending row for the next sweep when the drain cannot read the fleet', async () => {
      // Arrange
      const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
      await h.teller.tell(standing());
      const realFleet = h.ports.fleet;
      h.ports.fleet = async () => {
        throw new Error('fleet unreadable');
      };

      // Act
      await h.teller.reconcile();
      const during = h.nudges.length;
      h.ports.fleet = realFleet;
      await h.teller.reconcile();

      // Assert
      should(during).equal(0);
      should(h.nudges).have.length(1);
    });

    it('should not let one row whose masking throws stop the rest of the drain', async () => {
      // Arrange: two incidents; the first one cannot be masked
      const h = harness([view({ id: 'a', parent: 'boss' }), view({ id: 'b', parent: 'boss' }), view({ id: 'boss' })], {
        mask: async text => {
          if (text.includes('POISON')) throw new Error('masking failed');
          return text;
        },
      });
      await h.teller.tell(request({ sessionId: 'a', cause: stuck, causeKey: 'prompt:aaaaaaaaaaaaaaaa:1' }));
      await h.teller.tell(request({ sessionId: 'b', cause: stuck, causeKey: 'prompt:bbbbbbbbbbbbbbbb:1' }));
      const memory = h.stored();
      const poisoned = Object.fromEntries(
        Object.entries(memory).map(([key, record]) => [
          key,
          record.payload?.sessionId === 'a' && record.payload !== undefined
            ? { ...record, payload: { ...record.payload, message: 'POISON' } }
            : record,
        ]),
      );
      const poisonedHarness = harness(
        [view({ id: 'a', parent: 'boss' }), view({ id: 'b', parent: 'boss' }), view({ id: 'boss' })],
        {
          memory: poisoned,
          mask: async text => {
            if (text.includes('POISON')) throw new Error('masking failed');
            return text;
          },
        },
      );

      // Act
      await poisonedHarness.teller.reconcile();

      // Assert: b was still told
      should(poisonedHarness.nudges.map(sent => sent.message).some(message => message.includes('(b)'))).equal(true);
      should(
        journalled(poisonedHarness, 'fleet.warden_lead_unsent').some(entry => entry.data.why === 'delivery'),
      ).equal(true);
    });

    it('should not probe a told lead for a read, so an unread notice never becomes an owner item', async () => {
      // Arrange
      const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
      let probes = 0;
      (h.ports as { passiveRead?: () => Promise<'unread'> }).passiveRead = async () => {
        probes += 1;
        return 'unread';
      };

      // Act
      await h.teller.tell(standing());
      await h.teller.reconcile();
      h.advance(31 * 60_000);
      await h.teller.reconcile();

      // Assert
      should(probes).equal(0);
      should(h.notes).have.length(0);
    });

    it('should treat a new prompt with the very same words as a new incident, and the same episode as the same one', async () => {
      // Arrange
      const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);

      // Act
      const first = await h.tell(standing('1'));
      const replay = await h.tell(standing('1'));
      const second = await h.tell(standing('2'));

      // Assert
      should([first, replay, second]).eql(['lead', 'already', 'lead']);
      should(h.nudges).have.length(2);
    });
  });

  it('should tell the next lead up the line when the nearest one has finished', async () => {
    // Arrange
    const h = harness([
      view({ id: 'child', parent: 'boss' }),
      view({ id: 'boss', parent: 'top', status: 'stopped' }),
      view({ id: 'top' }),
    ]);

    // Act
    await h.tell(request());

    // Assert
    should(h.nudges.map(sent => sent.lead)).eql(['top']);
  });

  it('should not say the id when the fleet does not know the ferret', async () => {
    // Arrange
    const h = harness([]);

    // Act
    await h.tell(request({ sessionId: 'ghost', causeKey: 'ghost@1' }));

    // Assert
    should(h.notes[0]?.subject).startWith('A ferret');
    should(h.notes[0]?.subject).not.containEql('ghost');
  });
});

describe('never a flood', () => {
  it('should record without delivery, and continue recording while an earlier recipient is stalled', async () => {
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    h.ports.nudge = async () => {
      entered();
      await new Promise<void>(resolve => {
        release = resolve;
      });
    };
    should(await h.teller.tell(request())).equal('pending');
    should(h.nudges).have.length(0);
    const drain = h.teller.reconcile();
    await started;
    should(await h.teller.tell(request({ causeKey: 'another-death' }))).equal('pending');
    await h.teller.reconcile(); // overlapping drain is bounded rather than queued
    release();
    await drain;
    should(Object.keys(h.stored())).have.length(2);
  });

  it('should supersede a proposal on committed No so a later lead gets only the rejection', async () => {
    const h = harness([
      view({ id: 'child', parent: 'boss' }),
      view({ id: 'boss', parent: 'top' }),
      view({ id: 'top' }),
    ]);
    const cause = {
      kind: 'move_rejected',
      from: 'a',
      to: 'b',
      because: 'investigation found it stuck',
      why: { code: 'not_allowed' },
    } as const;
    await h.tell(request({ cause, causeKey: 'proposal', ownerItem: 'approval' }));
    should(
      await h.teller.tell(
        request({
          cause: { ...cause, why: { code: 'owner_declined' } },
          causeKey: 'no',
          supersedesOwnerItem: 'approval',
        }),
      ),
    ).equal('pending');
    h.setFleet([
      view({ id: 'child', parent: 'boss' }),
      view({ id: 'boss', parent: 'top', status: 'completed' }),
      view({ id: 'top' }),
    ]);
    await h.teller.reconcile();
    const next = h.nudges.filter(row => row.lead === 'top');
    should(next).have.length(1);
    should(next[0]?.message).containEql('The owner said No');
    should(next[0]?.message).not.containEql('fy ferret move child -a b');
    await h.teller.reconcile();
    should(h.nudges.filter(row => row.lead === 'top')).have.length(1);
  });

  it('should bound one drain independently of the number of pending reports', async () => {
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
    for (let n = 0; n < 10; n++) await h.teller.tell(request({ causeKey: `death-${n}` }));
    await h.teller.reconcile();
    should(h.nudges).have.length(8);
    await h.teller.reconcile();
    should(h.nudges).have.length(10);
  });
  it('should persist before sending and reuse the Mailbox id after a failed receipt write and restart', async () => {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    const write = h.ports.memory.write;
    const attempts: (string | undefined)[] = [];
    const delivered = new Set<string | undefined>();
    let writes = 0;
    h.ports.memory.write = async memory => {
      if (++writes === 3) throw new Error('receipt failed');
      await write(memory);
    };
    h.ports.nudge = async (_lead, _message, sendId) => {
      should(Object.values(h.stored())[0]).containEql({ pending: true });
      attempts.push(sendId);
      delivered.add(sendId);
    };
    await h.tell(request());
    await new WardenLeadTeller(h.ports).reconcile();
    should(attempts).have.length(2);
    should(attempts[0]).equal(attempts[1]);
    should(attempts[0]).startWith('warden-lead-');
    should(delivered.size).equal(1);
    should(Object.values(h.stored())[0]).not.have.property('pending');
  });

  it('should recover an owner attempt after its receipt write fails without retrying the lead', async () => {
    const h = harness([view({ id: 'child', status: 'failed' })]);
    const write = h.ports.memory.write;
    let writes = 0;
    h.ports.memory.write = async memory => {
      if (++writes === 3) throw new Error('receipt failed');
      await write(memory);
    };
    await h.tell(request());
    await new WardenLeadTeller(h.ports).reconcile();
    should(h.notes.map(note => note.sourceRef)).have.length(2);
    should(h.notes[0]?.sourceRef).equal(h.notes[1]?.sourceRef);
    should(h.nudges).have.length(0);
  });

  it('should not hand a resolved incident to a new lead', async () => {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    await h.tell(request());
    h.setFleet([view({ id: 'child', parent: 'boss', status: 'running' }), view({ id: 'boss', status: 'completed' })]);
    await h.teller.reconcile();
    should(h.notes).have.length(0);
  });
  it('should settle an incident whose ferret died again later, or whose limit has lifted, without telling a new lead', async () => {
    // Arrange
    const withState = (spec: Spec, state: Record<string, unknown>): WardenSessionView => {
      const base = view(spec);
      return { ...base, state: { ...base.state, ...state } } as WardenSessionView;
    };
    const died = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    const limited = harness([
      withState({ id: 'child', parent: 'boss', status: 'running' }, { status: 'rate_limited' }),
      view({ id: 'boss' }),
    ]);
    const moveCause: LeadCause = {
      kind: 'cannot_move',
      from: 'a',
      because: 'a hit its usage limit',
      why: { code: 'no_login', tried: 'Tried b.' },
    };

    // Act
    await died.tell(request());
    died.setFleet([
      withState({ id: 'child', parent: 'boss', status: 'failed' }, { finishedAt: '2026-12-18T17:55:00.000Z' }),
      view({ id: 'boss', status: 'completed' }),
    ]);
    await died.teller.reconcile();
    await limited.tell(request({ cause: moveCause, causeKey: 'limit-1' }));
    limited.setFleet([
      view({ id: 'child', parent: 'boss', status: 'running' }),
      view({ id: 'boss', status: 'completed' }),
    ]);
    await limited.teller.reconcile();

    // Assert
    for (const h of [died, limited]) {
      should(Object.values(h.stored()).map(record => record.payload?.unresolved)).eql([false]);
      should(h.nudges).have.length(1);
      should(h.notes).have.length(0);
    }
  });
  it('should reconcile an unresolved refusal without the action resubmitting it', async () => {
    const h = harness([
      view({ id: 'child', parent: 'boss', status: 'failed' }),
      view({ id: 'boss', parent: 'top' }),
      view({ id: 'top' }),
    ]);
    await h.tell(request());
    h.setFleet([
      view({ id: 'child', parent: 'boss', status: 'failed' }),
      view({ id: 'boss', parent: 'top', status: 'completed' }),
      view({ id: 'top' }),
    ]);
    await h.teller.reconcile();
    await h.teller.reconcile();
    should(h.nudges.map(sent => sent.lead)).eql(['boss', 'top']);
  });
  it('should tell the same cause once however many sweeps see it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);

    // Act
    const outcomes = [];
    for (let sweep = 0; sweep < 6; sweep += 1) outcomes.push(await h.tell(request()));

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
    await h.tell(request());
    await h.tell(request({ causeKey: 'child@2026-12-18T17:55:00.000Z' }));
    await h.tell(request({ cause: rejected, causeKey: 'a->b' }));

    // Assert
    should(h.nudges).have.length(3);
  });

  it('should tell one cause once even when two paths tell it at the same moment', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);

    // Act
    const outcomes = await Promise.all([h.tell(request()), h.tell(request())]);

    // Assert
    should(outcomes.toSorted()).eql(['already', 'lead']);
    should(h.nudges).have.length(1);
  });

  it('should tell the owner once, however many sweeps see a ferret nobody leads', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    for (let sweep = 0; sweep < 4; sweep += 1) await h.tell(request());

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
    await h.tell(request());

    // Act: the lead finishes; the same cause is seen again and again.
    h.setFleet([
      view({ id: 'child', parent: 'boss', status: 'failed' }),
      view({ id: 'boss', parent: 'top', status: 'stopped' }),
      view({ id: 'top' }),
    ]);
    const second = await h.tell(request());
    const third = await h.tell(request());

    // Assert
    should([second, third]).eql(['lead', 'already']);
    should(h.nudges.map(sent => sent.lead)).eql(['boss', 'top']);
  });

  it('should tell the owner once when the lead it told is gone from the records', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    await h.tell(request());

    // Act
    h.setFleet([view({ id: 'child', parent: 'boss', status: 'failed' })]);
    const second = await h.tell(request());
    const third = await h.tell(request());

    // Assert
    should([second, third]).eql(['owner', 'already']);
    should(h.notes).have.length(1);
  });

  it('should retain an unresolved cause after a day without repeating it', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })]);
    await h.tell(request());

    // Act
    h.advance(LEAD_TOLD_RETENTION_MS - 60_000);
    const within = await h.tell(request());
    h.advance(120_000);
    const after = await h.tell(request());

    // Assert
    should([within, after]).eql(['already', 'already']);
    should(h.nudges).have.length(1);
  });
});

describe('a message that cannot be typed', () => {
  it('should skip a duplicate owner notice only when the exact owner item is still present', async () => {
    for (const coverage of ['present', 'gone', 'unreadable'] as const) {
      const h = harness([view({ id: 'child', status: 'failed' })]);
      h.ports.ownerItemExists = async key => {
        should(key).equal('exact-proposal');
        if (coverage === 'unreadable') throw new Error('asks unavailable');
        return coverage === 'present';
      };
      should(await h.tell(request({ ownerItem: 'exact-proposal' }))).equal('owner');
      should(h.notes).have.length(coverage === 'present' ? 0 : 1);
    }
  });
  it('should mask refusal text before lead delivery, truncation, storage and the quiet fallback', async () => {
    const sentinel = 'SENTINEL_PRIVATE_REFUSAL';
    for (const lead of [true, false]) {
      const h = harness(
        [view({ id: 'child', parent: 'boss', status: 'failed' }), ...(lead ? [view({ id: 'boss' })] : [])],
        { mask: async text => text.replaceAll(sentinel, '[masked]') },
      );
      await h.tell(
        request({
          cause: { ...DEATH, outcome: { status: 'left', why: { code: 'refused', reason: sentinel } } } as LeadCause,
        }),
      );
      should(JSON.stringify([h.nudges, h.notes, h.stored()])).not.containEql(sentinel);
      should(JSON.stringify([h.nudges, h.notes])).containEql('[masked]');
    }
  });

  it('should fail closed if masking fails at the key, report or delivery boundary', async () => {
    for (const failAt of [1, 2, 99]) {
      let calls = 0;
      const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })], {
        mask: async text => {
          if (++calls === failAt || (failAt === 99 && text.startsWith('Warden notice') && calls >= 10))
            throw new Error('vault unavailable');
          return text;
        },
      });
      const outcome = await h.tell(request());
      should(outcome).equal('unsent');
      should(h.nudges).have.length(0);
      should(h.notes).have.length(0);
    }
  });

  it('should keep a lead-only report for the lead when nobody leads, and never write an owner note for it', async () => {
    // Arrange: no live lead, and the caller says the owner is told elsewhere (the mover's own notice).
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    const outcome = await h.tell(request({ ownerFallback: false, leadOnly: true }));
    h.advance(6 * 60_000);
    await h.teller.reconcile();

    // Assert
    should(outcome).equal('unsent');
    should(h.notes).have.length(0);
    should(h.nudges).have.length(0);
    should(Object.values(h.stored())[0]?.pending).equal(true);
  });

  it('should never fall back to the owner when the lead send was refused at the call because the internet went, and tell the lead online', async () => {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })], {
      nudgeRefusedOffline: true,
    });
    should(await h.tell(request())).equal('unsent');
    should(h.notes).have.length(0);
    should(journalled(h, 'fleet.warden_lead_unreached')).have.length(0);
    should(Object.values(h.stored())[0]?.pending).equal(true);
  });

  it('should quietly fall back after a failed lead send even if the caller claimed owner coverage', async () => {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })], {
      nudgeFails: true,
    });
    should(await h.tell(request({ ownerFallback: false }))).equal('owner');
    should(h.notes).have.length(1);
  });
  it('should be journalled once, fall back to the owner’s quiet list, and never be retried', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })], {
      nudgeFails: true,
    });

    // Act
    const outcomes = [];
    for (let sweep = 0; sweep < 5; sweep += 1) outcomes.push(await h.tell(request()));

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
    for (let sweep = 0; sweep < 4; sweep += 1) outcomes.push(await h.tell(request()));

    // Assert
    should(outcomes).eql(['unsent', 'already', 'already', 'already']);
    should(journalled(h, 'fleet.warden_lead_unsent')).have.length(1);
    should(h.notes).have.length(1);
  });

  it('should treat a notice that is already open as told', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })], { ownerWrite: 'unchanged' });

    // Act
    const outcome = await h.tell(request());

    // Assert
    should(outcome).equal('owner');
  });

  it('should still fall back when only a boolean claims that the owner was told', async () => {
    // Arrange
    const h = harness([view({ id: 'child', status: 'failed' })]);

    // Act
    const first = await h.tell(request({ ownerFallback: false }));
    const second = await h.tell(request({ ownerFallback: false }));

    // Assert
    should([first, second]).eql(['owner', 'already']);
    should(h.notes).have.length(1);
    should(h.nudges).have.length(0);
  });

  it('should send nothing when the memory of what was told cannot be read, and say so', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { readFails: true });

    // Act
    const outcome = await h.tell(request());

    // Assert
    should(outcome).equal('unsent');
    should(h.nudges).have.length(0);
    should(journalled(h, 'fleet.warden_lead_unsent')[0]?.data).containEql({ sessionId: 'child' });
  });

  it('should send nothing when the fleet cannot be read, and say so', async () => {
    // Arrange
    const h = harness([], { fleetFails: true });

    // Act
    const outcome = await h.tell(request());

    // Assert
    should(outcome).equal('unsent');
    should(h.nudges).have.length(0);
    should(journalled(h, 'fleet.warden_lead_unsent')).have.length(1);
  });

  it('should send nothing when the attempt cannot be persisted, and say so', async () => {
    // Arrange
    const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })], { writeFails: true });

    // Act
    const outcome = await h.tell(request());

    // Assert
    should(outcome).equal('unsent');
    should(h.nudges).have.length(0);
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
    const outcome = await h.tell(request());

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

describe('a lead that never reads its notice', () => {
  const FLEET = () => [view({ id: 'child', parent: 'boss', status: 'failed' }), view({ id: 'boss' })];
  type State = 'read' | 'unread' | 'absent';
  /** A told cause whose passive receipt is read by the ports as `state`, and every question put to them. */
  async function told(state: State | 'throws' | 'noPort') {
    const h = harness(FLEET());
    const asked: [string, string][] = [];
    if (state !== 'noPort')
      h.ports.passiveRead = async (lead, sendId) => {
        asked.push([lead, sendId]);
        if (state === 'throws') throw new Error('ledger unreadable');
        return state;
      };
    await h.tell(request());
    return { h, asked };
  }
  const MIN = 60_000;

  it('should leave a notice alone until it has waited 30 minutes, then ask once whether it was read', async () => {
    // Arrange
    const { h, asked } = await told('read');

    // Act
    h.advance(29 * MIN);
    await h.teller.reconcile();
    const early = asked.length;
    h.advance(2 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();

    // Assert: a read notice is remembered as read and never probed or escalated again.
    should(early).equal(0);
    should(asked).have.length(1);
    should(asked[0]?.[0]).equal('boss');
    should(Object.values(h.stored())[0]?.read).be.true();
    should(h.notes).have.length(0);
  });

  it('should give the owner ONE quiet notice, and say so, when the lead never read it', async () => {
    // Arrange
    const { h } = await told('unread');

    // Act
    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();
    h.advance(60 * MIN);
    await h.teller.reconcile();

    // Assert
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).containEql('the lead did not read its notice in 30 minutes');
    should(h.notes[0]?.why).not.containEql('no live autonomous lead could receive');
    should(h.notes[0]).not.have.property('ping');
    const record = Object.values(h.stored())[0];
    should(record?.to).equal('owner');
    should(record?.unreadBy).equal('boss');
    should(h.nudges).have.length(1);
    should(journalled(h, 'fleet.warden_lead_unread')).have.length(1);
    should(journalled(h, 'fleet.warden_lead_owner_noted')).have.length(0);
  });

  const HANG: LeadCause = { kind: 'unanswered', stopped: false };
  const HANGING = (): readonly WardenSessionView[] => [
    view({ id: 'child', parent: 'boss', status: 'running' }),
    view({ id: 'boss', parent: 'top' }),
    view({ id: 'top' }),
  ];

  it('should hand the report of a ferret that hangs over with the owner’s own words for its end', async () => {
    const h = harness(HANGING());
    const given: unknown[] = [];
    const { nudge } = h.ports;
    (h.ports as { nudge: WardenLeadTellerPorts['nudge'] }).nudge = async (...told) => {
      given.push(told[4]);
      await nudge(...told);
    };
    await h.tell(request({ cause: HANG }));
    await h.tell(request({ cause: { kind: 'finished', fact: 'its task is closed' }, causeKey: 'child@done' }));
    should(given).have.length(2);
    should(given[0]).match({
      sessionId: 'child',
      subject: /does not answer$/,
      why: /no lead has helped it in 10 minutes/,
      ping: true,
    });
    should(given[1]).be.undefined();
    should(h.nudges[0]?.message).containEql('fy send child');
    should(h.nudges[0]?.message).containEql('but an act is');

    // The Warden's own stop is told in the same way; there is nothing left to do about a hang.
    await h.tell(request({ cause: { kind: 'unanswered', stopped: true }, causeKey: 'child@stopped' }));
    should((given[2] as { sourceRef: string }).sourceRef).startWith('warden-lead-report.unanswered.stopped.');
    should(given[2]).not.have.property('ping');
    await h.tell(request({ cause: { ...HANG, loop: true }, causeKey: 'child@loop' }));
    should(given[3]).not.have.property('ping');
    should(h.nudges[2]?.message).endWith('No reply is needed.');
  });

  it('should say that the owner’s notice of a hang stands only when it was written, so that it is tried again', async () => {
    const h = harness(HANGING());
    const notice = {
      sessionId: 'child',
      sourceRef: 'warden-hang',
      subject: 'child does not answer',
      why: 'Nobody helped.',
    };
    const stands = async (noteOwner: () => Promise<string>): Promise<boolean> => {
      Object.assign(h.ports, { noteOwner });
      return await h.teller.noteHang(notice);
    };
    should(await stands(async () => 'created')).be.true();
    should(await stands(async () => 'unchanged')).be.true();
    should(await stands(async () => 'rejected')).be.false();
    should(await stands(async () => 'offline')).be.false();
    should(await stands(async () => await Promise.reject(new Error('disk full')))).be.false();
  });

  it('should buzz for one that hangs, whoever leads it, and for no other: a loop, one that died, one the Warden stopped for its lead', async () => {
    const alone = view({ id: 'child', status: 'running' });
    const pings = async (fleet: readonly WardenSessionView[], cause: LeadCause): Promise<unknown[]> => {
      const h = harness(fleet, { nudgeFails: true });
      await h.tell(request({ cause }));
      return h.notes.map(note => note.ping);
    };
    should(await pings([alone], HANG)).eql([true]);
    should(await pings([alone], { ...HANG, loop: true })).eql([undefined]);
    should(await pings([view({ id: 'child', status: 'failed' })], DEATH)).eql([undefined]);
    should(await pings(HANGING(), HANG)).eql([true]);
    should(await pings(HANGING(), { ...HANG, loop: true })).eql([undefined]);
    should(await pings([alone], { ...HANG, stopped: true })).eql([true]);
    should(await pings(HANGING(), { ...HANG, stopped: true })).eql([undefined]);
  });

  it('should say of one the Warden did not touch that it did nothing', async () => {
    const h = harness(HANGING());
    await h.tell(request({ cause: { kind: 'unanswered', stopped: false, untouched: true } }));
    should(h.nudges[0]?.message).containEql('does not answer. The Warden did nothing to it.');
  });

  /** `child` under `boss` under `top`; `refuses` names the leads that cannot be given a notice. */
  const LINE = (): readonly WardenSessionView[] => [
    view({ id: 'child', parent: 'boss', status: 'failed' }),
    view({ id: 'boss', parent: 'top' }),
    view({ id: 'top' }),
  ];
  const refusing = (h: ReturnType<typeof harness>, refuses: Set<string>): void => {
    const { nudge } = h.ports;
    (h.ports as { nudge: WardenLeadTellerPorts['nudge'] }).nudge = async (lead, message, sendId) => {
      if (refuses.has(lead)) throw new Error('typing refused');
      await nudge(lead, message, sendId);
    };
  };

  it('should go from lead to lead, thirty minutes at each, and to the owner only when the last one did not read it', async () => {
    // Arrange
    const h = harness(LINE());
    h.ports.passiveRead = async () => 'unread';
    await h.tell(request());

    // Act + Assert
    should(h.nudges.map(each => each.lead)).eql(['boss']);
    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();
    should(h.nudges.map(each => each.lead)).eql(['boss', 'top']);
    should(h.nudges[1]?.message).equal(h.nudges[0]?.message);
    should(Object.values(h.stored())[0]).containEql({ to: 'lead', lead: 'top' });
    should(h.notes).eql([]);

    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();
    should(h.nudges).have.length(2);
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).containEql('did not read its notice');
  });

  it('should go to the next lead above at once when it cannot be given to one, and to the owner when none takes it', async () => {
    const h = harness(LINE());
    refusing(h, new Set(['boss']));
    should(await h.tell(request())).equal('lead');
    should(h.nudges.map(each => each.lead)).eql(['top']);
    should(h.notes).eql([]);

    const nobody = harness(LINE(), { nudgeFails: true });
    should(await nobody.tell(request())).equal('owner');
    should(nobody.notes).have.length(1);
    should(nobody.notes[0]?.why).containEql('no live autonomous lead could receive');
  });

  it('should finish a cut-off attempt with the lead it was for', async () => {
    const h = harness(LINE());
    await h.tell(request());
    const [key, record] = Object.entries(h.stored())[0] ?? [];
    await h.ports.memory.write({ [key ?? '']: { ...(record as object), lead: 'top', pending: true } as never });
    await h.teller.reconcile();
    should(h.nudges.map(each => each.lead)).eql(['boss', 'top']);
  });

  it('should keep the report when the internet goes on its way to the next lead', async () => {
    const h = harness(LINE());
    let down = false;
    (h.ports as { offlineNow: () => Promise<boolean> }).offlineNow = async () => down;
    const { nudge } = h.ports;
    (h.ports as { nudge: WardenLeadTellerPorts['nudge'] }).nudge = async lead => {
      down = lead === 'boss';
      throw new Error('typing refused');
    };
    await h.teller.tell(request());
    await h.teller.reconcile();
    should(Object.values(h.stored())[0]).containEql({ lead: 'boss', pending: true });
    should(h.notes).eql([]);
    down = false;
    (h.ports as { nudge: WardenLeadTellerPorts['nudge'] }).nudge = nudge;
    await h.teller.reconcile();
    should(h.nudges.map(each => each.lead)).eql(['boss']);
  });

  it('should say the lead did not read it even when the owner text was cut before its closing line', async () => {
    // Arrange
    const { h } = await told('unread');
    const record = Object.values(h.stored())[0] as NonNullable<ReturnType<typeof h.stored>[string]>;
    const [key] = Object.keys(h.stored());
    await h.ports.memory.write({
      [key ?? '']: { ...record, payload: { ...(record.payload as object), why: 'cut short' } } as never,
    });

    // Act
    h.advance(31 * MIN);
    await h.teller.reconcile();

    // Assert
    should(h.notes[0]?.why).equal(
      'cut short\nNothing to answer: the lead did not read its notice in 30 minutes, so the Warden is telling you.',
    );
  });

  it('should finish an interrupted fallback as an unread one', async () => {
    // Arrange: the owner write was pending when the daemon stopped.
    const { h } = await told('unread');
    const [key, record] = Object.entries(h.stored())[0] ?? [];
    await h.ports.memory.write({
      [key ?? '']: { ...(record as object), to: 'owner', pending: true, unreadBy: 'boss' } as never,
    });

    // Act
    await h.teller.reconcile();

    // Assert
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).containEql('did not read its notice');
    should(Object.values(h.stored())[0]?.unreadBy).equal('boss');
  });

  it('should remember a refused owner notice as tried, not retry it every sweep', async () => {
    // Arrange
    const h = harness(FLEET(), { ownerWrite: 'rejected' });
    h.ports.passiveRead = async () => 'unread';
    await h.tell(request());

    // Act: the first telling fell back (the owner write is refused), so this lead never read anything.
    const record = Object.values(h.stored())[0];
    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();

    // Assert
    should(record?.to).equal('lead');
    should(h.notes).have.length(1);
    should(Object.values(h.stored())[0]?.to).equal('unsent');
    should(journalled(h, 'fleet.warden_lead_unsent')).have.length(1);
  });

  it('should fall back to nobody when whether it was read cannot be known', async () => {
    for (const state of ['absent', 'throws', 'noPort'] as const) {
      // Arrange
      const { h } = await told(state);

      // Act
      h.advance(31 * MIN);
      await h.teller.reconcile();

      // Assert
      should(h.notes).have.length(0);
      should(Object.values(h.stored())[0]?.to).equal('lead');
    }
  });

  /** `count` told causes (each its own key), delivered to the lead, whose receipts are then 31 minutes old. */
  async function agedCauses(count: number, state: State) {
    const h = harness(FLEET());
    const asked: string[] = [];
    h.ports.passiveRead = async (_lead, sendId) => {
      asked.push(sendId);
      return state;
    };
    for (let index = 1; index <= count; index++)
      await h.teller.tell(request({ causeKey: `child@${index}`, cause: diedAt(`2026-12-18T17:${index}:00.000Z`) }));
    while (Object.values(h.stored()).some(record => record.pending === true)) await h.teller.reconcile();
    h.advance(31 * MIN);
    return { h, asked };
  }

  it('should remember an absent answer, and never ask about that notice again', async () => {
    // Arrange
    const { h, asked } = await agedCauses(1, 'absent');

    // Act
    await h.teller.reconcile();
    await h.teller.reconcile();
    await h.teller.reconcile();

    // Assert
    should(asked).have.length(1);
    should(h.notes).have.length(0);
  });

  it('should ask again after a failed answer, since a failure is not knowledge', async () => {
    // Arrange
    const { h, asked } = await told('throws');

    // Act
    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();

    // Assert
    should(asked).have.length(2);
    should(h.notes).have.length(0);
  });

  it('should ask at most eight questions in one drain, and the rest on the next ones', async () => {
    // Arrange
    const { h, asked } = await agedCauses(10, 'absent');

    // Act
    await h.teller.reconcile();
    const first = asked.length;
    await h.teller.reconcile();
    const second = asked.length;
    await h.teller.reconcile();

    // Assert: each notice is asked once; none is asked twice.
    should(first).equal(8);
    should(second).equal(10);
    should(asked.length).equal(10);
    should(new Set(asked).size).equal(10);
  });

  it('should not let a probe spend the delivery budget, nor deliver past the budget of eight', async () => {
    // Arrange: one aged notice that was never read, listed AFTER eight reports still to be told.
    const { h } = await agedCauses(1, 'unread');
    const [old] = Object.entries(h.stored());
    for (let index = 1; index <= 8; index++)
      await h.teller.tell(
        request({ causeKey: `child@fresh${index}`, cause: diedAt(`2026-12-18T17:5${index}:00.000Z`) }),
      );
    await h.ports.memory.write(
      Object.fromEntries([...Object.entries(h.stored()).filter(([key]) => key !== old?.[0]), old as never]),
    );

    // Act
    await h.teller.reconcile();
    const early = h.notes.length;
    await h.teller.reconcile();

    // Assert: the eight deliveries used the budget, so the owner fallback waited one drain; it is not lost.
    should(early).equal(0);
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).containEql('did not read its notice');
  });

  it('should not ask more than eight questions even when each answer is "unread"', async () => {
    // Arrange
    const { h, asked } = await agedCauses(10, 'unread');

    // Act
    await h.teller.reconcile();

    // Assert
    should(asked).have.length(8);
    should(h.notes).have.length(8);
  });

  it('should not probe a cause that is no longer open, or a lead that has finished (that is the handoff)', async () => {
    // Arrange
    const { h, asked } = await told('unread');

    // Act: the ferret came back, so there is nothing left to read.
    h.setFleet([view({ id: 'child', parent: 'boss', status: 'running' }), view({ id: 'boss' })]);
    h.advance(31 * MIN);
    await h.teller.reconcile();

    // Assert
    should(asked).have.length(0);
    should(h.notes).have.length(0);
  });

  it('should read the fleet once per drain, however many reports it carries, and outside the recording lock', async () => {
    // Arrange
    const h = harness(FLEET());
    for (const index of [1, 2, 3])
      await h.teller.tell(
        request({ causeKey: `child@${index}`, cause: { ...DEATH, diedAt: `2026-12-18T17:5${index}:00.000Z` } }),
      );
    let reads = 0;
    const read = h.ports.fleet;
    h.ports.fleet = async () => {
      reads += 1;
      return await read();
    };

    // Act
    await h.teller.reconcile();

    // Assert
    should(reads).equal(1);
    should(h.nudges).have.length(3);
  });
});

describe('N: transcript-loop words through the durable outbox', () => {
  it.each(['lead', 'owner'] as const)(
    'delivers one truthful word to %s while the child is still running, including after rearm',
    async destination => {
      const h = harness([
        view({ id: 'child', status: 'running', ...(destination === 'lead' ? { parent: 'boss' } : {}) }),
        view({ id: 'boss' }),
      ]);
      const loop = request({
        causeKey: 'tool-loop:stable-first-record',
        cause: {
          kind: 'tool_loop',
          episode: 'stable-first-record',
          step: 'Bash [MASKED]',
          count: 5,
          since: '2026-12-18T18:00:00.000Z',
        },
      });
      should(await h.tell(loop)).equal(destination);
      const sentence =
        'child seems to repeat the same failing step: Bash [MASKED], 5 times since 10:00; Warden did nothing.';
      if (destination === 'lead') should(h.nudges[0]?.message).equal(sentence);
      else should(h.notes[0]?.why).containEql(sentence.replace('child', 'A ferret'));
      const replacement = new WardenLeadTeller(h.ports);
      should(await replacement.tell(loop)).equal('already');
      await replacement.reconcile();
      should(h.nudges.length + h.notes.length).equal(1);
      should(Object.values(h.stored())[0]?.payload?.unresolved).equal(false);
    },
  );
});

for (const network of NETWORKS)
  for (const recipient of ['lead', 'owner'])
    it('offline teller ' + recipient + ': ' + network, async () => {
      const h = harness(
        recipient === 'lead' ? [view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })] : [view({ id: 'child' })],
      );
      Object.assign(h.ports, { offlineNow: offlineGate(network) });
      await h.tell(request());
      should(h.nudges.length + h.notes.length).equal(network === 'refused' ? 0 : 1);
      if (network === 'refused') should(h.stored()).be.undefined();
    });
it('holds a pending lead delivery without spending a retry, then resumes it', async () => {
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  await h.teller.tell(request({ cause: { kind: 'prompt_stuck', why: { code: 'standing' } } }));
  const before = structuredClone(h.stored());
  Object.assign(h.ports, { offlineNow: offlineGate('refused') });
  await h.teller.reconcile();
  should(h.stored()).eql(before);
  should(h.nudges).eql([]);
  Object.assign(h.ports, { offlineNow: offlineGate('one-answer') });
  await h.teller.reconcile();
  should(h.nudges).have.length(1);
});

it('does not spend a lead-only attempt if the link fails while masking the delivery', async () => {
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  await h.teller.tell(request({ cause: { kind: 'prompt_stuck', why: { code: 'standing' } } }));
  const before = structuredClone(h.stored());
  let down = false;
  Object.assign(h.ports, {
    offlineNow: async () => down,
    mask: async (text: string) => {
      down = true;
      return text;
    },
  });
  await h.teller.reconcile();
  should(h.nudges).eql([]);
  should(h.stored()).eql(before);
});
it('does not raise or spend an owner fallback if the link fails during redaction', async () => {
  const h = harness([view({ id: 'child' })]);
  await h.teller.tell(request());
  const before = structuredClone(h.stored());
  let down = false;
  Object.assign(h.ports, {
    offlineNow: async () => down,
    mask: async (text: string) => {
      down = true;
      return text;
    },
  });
  await h.teller.reconcile();
  should(h.notes).eql([]);
  should(h.stored()).eql(before);
});
it('holds CI judgement when a pending lead report is offline', async () => {
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  const still = { project: 'p', repo: { owner: 'o', name: 'r' }, base: 'main', sha: 'a', check: 'test' };
  await h.teller.tell(request({ still }));
  let looked = 0;
  Object.assign(h.ports, {
    offlineNow: offlineGate('refused'),
    stillTrue: async () => {
      looked++;
      return false;
    },
  });
  const before = structuredClone(h.stored());
  await h.teller.reconcile();
  should(looked).equal(0);
  should(h.stored()).eql(before);
});

it('returns an owner fallback claim when connectivity fails during its write', async () => {
  const h = harness([view({ id: 'child' })]);
  await h.teller.tell(request());
  const before = structuredClone(h.stored());
  let down = false;
  Object.assign(h.ports, { offlineNow: async () => down });
  const write = h.ports.memory.write;
  h.ports.memory.write = async memory => {
    await write(memory);
    if (Object.values(memory).some(row => row.to === 'owner' && row.pending === true)) down = true;
  };
  await h.teller.reconcile();
  should(h.notes).eql([]);
  should(h.stored()).eql(before);
});

it('drops a pending base report with a receipt when a fresh judgement proves it false', async () => {
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  const still = { project: 'p', repo: { owner: 'o', name: 'r' }, base: 'main', sha: 'a', check: 'test' };
  await h.teller.tell(request({ still }));
  Object.assign(h.ports, { stillTrue: async () => false });
  await h.teller.reconcile();
  should(h.nudges).eql([]);
  should(Object.values(h.stored())[0]?.payload?.unresolved).equal(false);
});
it('reads the report again after the mask and sends nothing when it stopped being true meanwhile', async () => {
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  const still = { project: 'p', repo: { owner: 'o', name: 'r' }, base: 'main', sha: 'a', check: 'test' };
  await h.teller.tell(request({ still }));
  let looks = 0;
  Object.assign(h.ports, {
    stillTrue: async () => {
      looks++;
      return looks === 1;
    },
  });
  await h.teller.reconcile();
  should(looks).equal(2);
  should(h.nudges).eql([]);
  should(Object.values(h.stored())[0]?.payload?.unresolved).equal(false);
});

it('an explicit offline send refusal returns the teller claim without a failed-send journal', async () => {
  const { OfflineRefusedError } = await import('../../daemon/lib/offline-guard.ts');
  const h = harness([view({ id: 'child', parent: 'boss' }), view({ id: 'boss' })]);
  await h.teller.tell(request({ cause: { kind: 'prompt_stuck', why: { code: 'standing' } } }));
  const before = structuredClone(h.stored());
  const events: string[] = [];
  h.ports.journal.record = type => {
    events.push(type);
  };
  h.ports.nudge = async () => {
    throw new OfflineRefusedError();
  };
  await h.teller.reconcile();
  should(h.stored()).eql(before);
  should(events).eql([]);
});

it('an owner fallback refused offline at its final Warden boundary returns its claim silently', async () => {
  const h = harness([view({ id: 'child' })]);
  await h.teller.tell(request());
  const before = structuredClone(h.stored());
  const events: string[] = [];
  h.ports.journal.record = type => {
    events.push(type);
  };
  Object.assign(h.ports, { noteOwner: async () => 'offline' });
  await h.teller.reconcile();
  should(h.stored()).eql(before);
  should(events).eql([]);
});

describe('a "login ended" notice once the login is signed in again', () => {
  const MIN = 60_000;
  /** A running ferret parked on login `a` (its row is saved with status running, as the walk saw): the lead was told and never reads it. */
  const PARKED: LeadCause = {
    kind: 'cannot_move',
    from: 'a',
    because: 'its login ended',
    why: { code: 'parked', words: 'no other login can take it.', login: 'a-login', resumesItself: true },
  };
  async function parked(signedIn: { value: boolean | undefined | 'throws' }) {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'running' }), view({ id: 'boss' })]);
    h.ports.passiveRead = async () => 'unread';
    h.ports.loginSignedIn = async () => {
      if (signedIn.value === 'throws') throw new Error('logins unreadable');
      return signedIn.value;
    };
    await h.tell(request({ cause: PARKED, causeKey: 'child-login-ended' }));
    return h;
  }

  it('should send nothing from the 30-minute fallback once the login is signed in again', async () => {
    const signedIn: { value: boolean | undefined | 'throws' } = { value: false };
    const h = await parked(signedIn);
    should(h.nudges).have.length(1);
    h.advance(MIN);
    await h.teller.reconcile();
    signedIn.value = true;
    h.advance(MIN);
    await h.teller.reconcile();
    h.advance(31 * MIN);
    await h.teller.reconcile();
    await h.teller.reconcile();
    should(h.notes).have.length(0);
    should(Object.values(h.stored()).map(record => record.payload?.unresolved)).eql([false]);
  });

  it('should still send the owner notice when the login stays ended', async () => {
    const h = await parked({ value: false });
    h.advance(31 * MIN);
    await h.teller.reconcile();
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).containEql('did not read its notice');
  });

  it('should keep the notice standing when the login cannot be read (never settled on a guess)', async () => {
    for (const value of [undefined, 'throws'] as const) {
      const h = await parked({ value });
      h.advance(31 * MIN);
      await h.teller.reconcile();
      should(h.notes).have.length(1);
    }
  });

  it('should send nothing once the ferret has stopped, whether or not the login is back', async () => {
    const h = await parked({ value: false });
    h.setFleet([view({ id: 'child', parent: 'boss', status: 'stopped' }), view({ id: 'boss' })]);
    h.advance(31 * MIN);
    await h.teller.reconcile();
    should(h.notes).have.length(0);
  });

  it('should leave a refused-resume notice alone: that ferret is stopped on purpose of the refusal and still needs its owner', async () => {
    const h = harness([view({ id: 'child', parent: 'boss', status: 'stopped' }), view({ id: 'boss' })]);
    h.ports.passiveRead = async () => 'unread';
    h.ports.loginSignedIn = async () => true;
    await h.tell(
      request({
        cause: { kind: 'cannot_move', from: 'a', because: 'x', why: { code: 'resume_refused', reason: 'no room' } },
        causeKey: 'refused',
      }),
    );
    h.advance(31 * MIN);
    await h.teller.reconcile();
    should(h.notes).have.length(1);
  });
});

describe('a report that falls back to the owner keeps the reason and the way out', () => {
  const REFUSED: LeadCause = {
    kind: 'cannot_move',
    from: 'a',
    because: 'its login hit its usage limit',
    why: { code: 'resume_refused', reason: 'it has an open question' },
  };
  const wordsOf = (note: { subject: string; why: string }) => {
    const [first = '', ...rest] = note.why.split('\n');
    checkNoticeWords({ title: note.subject, why: first, context: rest.join('\n') });
  };

  it('should put a move report on the one list with the real cause and the options with their commands', async () => {
    const h = harness([view({ id: 'child', status: 'stopped' })]);
    const sentences: string[] = [];
    h.ports.noteMove = async (_id, sentence) => {
      sentences.push(sentence);
      return true;
    };
    should(await h.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('owner');
    should(sentences).have.length(1);
    should(sentences[0]).containEql('it has an open question');
    should(sentences[0]).containEql('fy resume child');
    should(sentences[0]).not.equal('You can:');
    should(sentences[0]?.length).be.belowOrEqual(240);
    should(h.notes).have.length(0);
  });

  it('should keep an owner’s No as a No, and still say what can be done', async () => {
    const h = harness([view({ id: 'child' })]);
    const sentences: string[] = [];
    h.ports.noteMove = async (_id, sentence) => {
      sentences.push(sentence);
      return true;
    };
    const cause: LeadCause = {
      kind: 'move_rejected',
      from: 'a',
      to: 'b',
      because: 'x',
      why: { code: 'owner_declined' },
    };
    should(await h.tell(request({ cause, causeKey: 'no' }))).equal('owner');
    should(sentences[0]).startWith('You said No to moving it.');
    should(sentences[0]).containEql('You can:');
  });

  it('should give a stopped ferret that is not on the list its own notice, and count the report delivered only then', async () => {
    const h = harness([view({ id: 'child', status: 'stopped' })]);
    h.ports.noteMove = async () => false;
    should(await h.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('owner');
    should(h.notes).have.length(1);
    const [note] = h.notes;
    should(note?.subject).equal('A ferret is stopped and needs you');
    should(note?.why.split('\n')[0]).match(/^Start it yourself/u);
    should(note?.why).containEql('Why: ');
    should(note?.why).containEql('`fy resume child`');
    if (note !== undefined) wordsOf(note);
    // Its own notice refused: not delivered, so it is tried again.
    const refused = harness([view({ id: 'child', status: 'stopped' })], { ownerWrite: 'rejected' });
    refused.ports.noteMove = async () => false;
    should(await refused.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('unsent');
  });

  it('should give every ferret that does not run and did not finish its own notice, whatever Ferrets says ended it', async () => {
    const ended = (kind: string): FerretSummary => ({ state: 'stopped', cause: { kind } }) as unknown as FerretSummary;
    for (const kind of ['start_failed', 'agent_crashed', 'login_ended']) {
      const h = harness([view({ id: 'child', status: statusOf(ended(kind)) })]);
      h.ports.noteMove = async () => false;
      should(await h.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('owner');
      should(h.notes.map(note => note.subject)).eql(['A ferret is stopped and needs you']);
    }
    const finished = harness([view({ id: 'child', status: statusOf(ended('completed')) })]);
    finished.ports.noteMove = async () => false;
    await finished.tell(request({ cause: REFUSED, causeKey: 'refused' }));
    should(finished.notes).have.length(0);
  });

  it('should keep a refused move report pending and deliver it at the next sweep, under its own key', async () => {
    const h = harness([view({ id: 'child', status: 'stopped' })]);
    h.ports.noteMove = async () => false;
    let write: 'rejected' | 'created' = 'rejected';
    h.ports.noteOwner = async notice => {
      h.notes.push(notice);
      return write;
    };
    should(await h.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('unsent');
    // Not given up: the record written before the attempt is still pending.
    should(Object.values(h.stored())[0]?.pending).equal(true);
    write = 'created';
    await h.teller.reconcile();
    const [record] = Object.values(h.stored());
    should(record?.to).equal('owner');
    should(record?.pending).not.equal(true);
    should(h.notes.at(-1)?.sourceRef).startWith('warden-stopped.cannot_move.');
  });

  it('should keep a move report pending when the list fails or cannot tell', async () => {
    for (const answer of [
      async (): Promise<boolean> => Promise.reject(new Error('the list could not be written')),
      async (): Promise<boolean | undefined> => undefined,
    ]) {
      const h = harness([view({ id: 'child', status: 'stopped' })]);
      h.ports.noteMove = answer;
      should(await h.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('unsent');
      should(Object.values(h.stored())[0]?.pending).equal(true);
      should(h.notes).have.length(0);
    }
  });

  it('should keep a move report pending while the roster is not complete, and call the ferret gone only when it is', async () => {
    const unsure = harness([]);
    unsure.ports.noteMove = async () => false;
    unsure.ports.rosterComplete = async () => false;
    should(await unsure.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('unsent');
    should(Object.values(unsure.stored())[0]?.pending).equal(true);
    unsure.ports.rosterComplete = async () => true;
    await unsure.teller.reconcile();
    should(Object.values(unsure.stored())[0]?.to).equal('owner');
    should(unsure.notes).have.length(0);
  });

  it('should read a ferret that is gone, or running again, as over or not yet told', async () => {
    const gone = harness([]);
    gone.ports.noteMove = async () => false;
    gone.ports.rosterComplete = async () => true;
    should(await gone.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('owner');
    should(gone.notes).have.length(0);
    const running = harness([view({ id: 'child', status: 'running' })]);
    running.ports.noteMove = async () => false;
    should(await running.tell(request({ cause: REFUSED, causeKey: 'refused' }))).equal('unsent');
    should(running.notes).have.length(0);
  });

  it('should tell the owner to open the ferret when a stored report names nothing they can do', async () => {
    const stored = {
      sessionId: 'child',
      message: 'Warden notice',
      subject: 'A ferret could not switch logins',
      why: 'It could not be started again.',
      sourceRef: 'warden-lead-report.cannot_move.abc',
      anomalyKind: 'lead_cannot_move',
      unresolved: true,
    };
    const h = harness([view({ id: 'child', status: 'failed' })], {
      memory: {
        'child:cannot_move:abc': { at: '2026-12-18T17:00:00.000Z', to: 'owner', pending: true, payload: stored },
      },
    });
    h.ports.noteMove = async () => false;
    await h.teller.reconcile();
    should(h.notes).have.length(1);
    should(h.notes[0]?.why).equal('Open it and decide what to do.\nWhy: It could not be started again.');
  });

  it('should put a report saved before the update into the new words when it is delivered, and change nothing stored', async () => {
    const old = {
      sessionId: 'child',
      message: 'Warden notice',
      subject:
        'mxko2u9z-c3d4b16d could not be moved: Not moved although claude-default hit its usage limit: no login could take it. No other login of the same harness is set up on this machine.',
      why:
        'Not moved although claude-default hit its usage limit: no login could take it. No other login of the same harness is set up on this machine, so it stays and resumes on its own.\nYou can:\n1. Stop it: `fy stop child`\n' +
        NO_LEAD_TAIL,
      sourceRef: 'warden-lead-report.died.abc',
      anomalyKind: 'lead_died',
      unresolved: true,
    };
    const h = harness([view({ id: 'child', status: 'failed' })], {
      memory: { 'child:died:abc': { at: '2026-12-18T17:00:00.000Z', to: 'owner', pending: true, payload: old } },
    });
    await h.teller.reconcile();
    should(h.notes).have.length(1);
    const [note] = h.notes;
    should(note?.subject.length).be.belowOrEqual(50);
    should(note?.subject).equal('A ferret died');
    should(note?.subject).not.match(/[a-z0-9]{8}-[0-9a-f]{8}/u);
    should(note?.why.split('\n')[0]?.length).be.belowOrEqual(160);
    should(note?.why.split('\n')[0]).equal('This is an older notice. All it said is below.');
    should(note?.why).containEql(
      'No other login of the same harness is set up on this machine, so it stays and resumes on its own.',
    );
    should(note?.why).containEql('mxko2u9z-c3d4b16d could not be moved');
    // The old text is a record and stays whole in the details (it says "harness"); the title and the first line are held to the words.
    if (note !== undefined) checkNoticeWords({ title: note.subject, why: note.why.split('\n')[0] ?? '', context: '' });
    should(Object.values(h.stored())[0]?.payload?.subject).equal(old.subject);
  });
});
