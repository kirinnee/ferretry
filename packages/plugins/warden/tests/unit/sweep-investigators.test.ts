import { describe, it } from 'bun:test';
import { WARDEN_INVESTIGATOR_MAX_SEQUENCE } from '../../daemon/lib/protocol.ts';
import should from 'should';
import { agentSpokenName, displayAgentName } from '../../daemon/lib/foreign.ts';
import { WardenCallsignTakenError, type WardenFleetSession } from '../../daemon/lib/index.ts';
import { at, enabled, harness, journalTypes, NOW, roomyCaps, session } from './sweep-harness.ts';

const INVESTIGATOR = /^warden-[0-9a-f]{6}$/u;

const suspect = (id: string): WardenFleetSession =>
  session({ id, status: 'awaiting_user', state: { lastActivityAt: at(-600) } });

const holding = (id: string, teammate: string): WardenFleetSession => {
  const base = session({ id });
  return { ...base, config: { ...base.config, teammate } };
};

describe('naming the investigators', () => {
  it('should ask for a system callsign, never a first name from the pool, however many wardens are spawned', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1'), suspect('s2'), suspect('s3')],
      spawn: async (request, call) => {
        return {
          sessionId: `w${call}`,
          createdAt: at(0),
          agent: request.agent,
          harness: 'claude',
          model: 'glm-5.2',
          modelSource: 'configured',
        };
      },
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns.length).be.above(0);
    for (const spawn of subject.spawns) should(spawn.teammate).match(INVESTIGATOR);
  });

  it('should give each warden its own next name and keep the sequence in the state', async () => {
    // Arrange
    const subject = harness({ config: enabled(), fleet: [suspect('s1'), suspect('s2')] });

    // Act
    await subject.service.run({ force: false });

    // Assert
    const names = subject.spawns.map(spawn => spawn.teammate);
    should(names[0]).equal('warden-000001');
    should(new Set(names).size).equal(names.length);
    should(subject.state().investigatorSequence).equal(names.length);
  });

  it('should carry the sequence across restarts through the stored state', async () => {
    // Arrange
    const first = harness({ config: enabled({ caps: roomyCaps }), fleet: [suspect('s1')] });
    await first.service.run({ force: false });
    const stored = JSON.parse(JSON.stringify(first.state()));
    const second = harness({ config: enabled({ caps: roomyCaps }), fleet: [suspect('s9')], state: stored });

    // Act
    await second.service.run({ force: false });

    // Assert
    should(first.spawns[0]?.teammate).equal('warden-000001');
    should(second.spawns[0]?.teammate).equal('warden-000002');
  });

  it('should skip a name a live session in the fleet still holds', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1'), holding('old', 'warden-000001'), holding('older', 'warden-000002')],
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns[0]?.teammate).equal('warden-000003');
  });

  it('should wrap from ffffff to 000001', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1')],
      state: { investigatorSequence: WARDEN_INVESTIGATOR_MAX_SEQUENCE },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns[0]?.teammate).equal('warden-000001');
    should(subject.state().investigatorSequence).equal(1);
  });

  it('should take the next free name and retry once when the name was taken, without striking the account', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1')],
      spawn: async (request, call) => {
        if (call === 0) throw new WardenCallsignTakenError(request.teammate ?? '');
        return {
          sessionId: `w${call}`,
          createdAt: at(0),
          agent: request.agent,
          harness: 'claude',
          model: 'glm-5.2',
          modelSource: 'configured',
        };
      },
    });

    // Act
    const actual = await subject.service.run({ force: false });

    // Assert
    should(subject.spawns.map(spawn => spawn.teammate)).deepEqual(['warden-000001', 'warden-000002']);
    should(actual.assignedWardens).deepEqual(['w1']);
    should(subject.state().failover?.strikes ?? {}).deepEqual({});
    should(subject.state().investigatorSequence).equal(2);
    should(journalTypes(subject)).containEql('fleet.warden_callsign_taken');
  });

  it('should not retry a second time when the second name is taken too', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1')],
      spawn: async request => {
        throw new WardenCallsignTakenError(request.teammate ?? '');
      },
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns.length).be.aboveOrEqual(2);
    should(subject.spawns.slice(0, 2).map(spawn => spawn.teammate)).deepEqual(['warden-000001', 'warden-000002']);
  });

  it('should record the investigator on the investigation, the status, the provenance and the journal', async () => {
    // Arrange
    const subject = harness({ config: enabled(), fleet: [suspect('s1')] });

    // Act
    await subject.service.run({ force: false });
    const status = await subject.service.status();

    // Assert
    should(subject.state().investigations?.[0]?.wardenName).equal('warden-000001');
    should(status.investigations?.[0]?.wardenName).equal('warden-000001');
    should([...subject.provenance.values()][0]?.investigator).equal('warden-000001');
    should(subject.journal.find(entry => entry.type === 'fleet.warden_assigned')?.data.investigator).equal(
      'warden-000001',
    );
  });

  it('should name the fleet-triage warden the same way', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: NOW - 60_000 } } })],
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns[0]?.teammate).match(INVESTIGATOR);
    should(subject.spawns[0]?.name).equal('Fleet triage');
  });
});

describe('showing a system callsign', () => {
  it('should keep its prefix and uppercase its digits, unlike a first name', () => {
    // Arrange / Act / Assert
    should(displayAgentName('warden-00002a')).equal('warden-00002A');
    should(displayAgentName('mary-jane')).equal('Mary-Jane');
    should(agentSpokenName({ teammate: 'warden-00002a', name: 'Fleet triage' })).equal('warden-00002A');
  });
});

describe("the sweep's daily history", () => {
  it('should show today as a real zero once the daemon has looked', async () => {
    // Arrange
    const subject = harness({ config: enabled() });

    // Act
    await subject.service.run({ force: false });
    const status = await subject.service.status();

    // Assert
    should(status.history?.map(entry => entry.day)).deepEqual(['2026-07-31']);
    should(status.history?.[0]?.moved).deepEqual({ auto: 0, jev: 0, llm: 0 });
  });

  it('should count what the owner did by hand under the owner', async () => {
    // Arrange
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1')],
      state: {
        lastAnomalies: [{ kind: 'unattended_question', sessionId: 's1', status: 'awaiting_user', detail: 'd' }],
      },
    });

    // Act
    await subject.service.leaveAlone('s1', '4h');
    const status = await subject.service.status();

    // Assert
    should(subject.state().actions?.[0]?.actor).equal('owner');
    should(status.history?.at(-1)?.cleared.owner).equal(1);
  });
});

describe('the number a last look compares before a cleanup', () => {
  it('should move when a ferret is blessed and hold still for a write that changes no blessing', async () => {
    const subject = harness({
      config: enabled(),
      fleet: [suspect('s1')],
      state: {
        lastAnomalies: [{ kind: 'unattended_question', sessionId: 's1', status: 'awaiting_user', detail: 'd' }],
      },
    });
    should(subject.service.blessingRevision()).equal(0);
    await subject.service.leaveAlone('s1', '4h');
    // Before and after the write, so a read taken between them is already old.
    const blessed = subject.service.blessingRevision();
    should(blessed).equal(2);
    await subject.service.noteAct({
      at: at(0),
      sessionId: 's1',
      action: 'bless',
      outcome: 'done',
      by: 'owner',
      actor: 'owner',
    } as never);
    should(subject.service.blessingRevision()).equal(blessed);
  });
});
