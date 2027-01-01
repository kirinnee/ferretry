import { describe, it } from 'bun:test';
import should from 'should';
import { hangsNow } from '../../daemon/features/shared.ts';
import {
  LADDER_BUSY_MS,
  hangRef,
  ladderHasCase,
  refTellsOfHang,
  refTellsOfStop,
  saysItHangs,
  stillHangs,
  type LeadRequest,
  type WardenAnomaly,
} from '../../daemon/lib/index.ts';
import { at, enabled, escalated, harness, NOW, session } from './sweep-harness.ts';

/** One ferret that hangs is one case: its lead hears of it, and the owner is told once at the very end. */

const flag = (kind: WardenAnomaly['kind'], more: Partial<WardenAnomaly> = {}) => ({
  sessionId: 'child',
  kind,
  ...more,
});
const episode = (more: object = {}) => ({
  recoveryEpisodes: {
    child: { at: at(-60), launch: 'L1', phase: 'pressed' as const, episode: at(-60), pressedAt: at(-60), ...more },
  },
});

describe('who has the case of a ferret that hangs', () => {
  it('should be the ladder for as long as it told somebody, and for a while after its last act', () => {
    const last = NOW - 60 * 60_000 + LADDER_BUSY_MS;
    should(ladderHasCase({}, flag('agent_frozen'), NOW)).be.false();
    should(ladderHasCase(episode({ told: true }), flag('agent_frozen'), NOW)).be.true();
    should(ladderHasCase(episode(), flag('agent_frozen'), last - 1)).be.true();
    should(ladderHasCase(episode(), flag('agent_frozen'), last)).be.false();
    should(ladderHasCase(episode({ lastActAt: at(-31) }), flag('agent_frozen'), last)).be.true();
  });

  it('should be for the flags that say it hangs, of that ferret alone', () => {
    const told = episode({ told: true });
    for (const kind of ['agent_frozen', 'sus_thinking', 'sus_subprocess'] as const)
      should(ladderHasCase(told, flag(kind), NOW)).be.true();
    should(ladderHasCase(told, flag('unattended_question'), NOW)).be.false();
    should(ladderHasCase(told, flag('agent_frozen', { sessionId: 'other' }), NOW)).be.false();
    should(saysItHangs(flag('agent_frozen', { fleetKey: 'all' }))).be.false();
  });

  it('should be over once the ladder let it go and the last sweep did not see it frozen', () => {
    const frozen = { ...flag('agent_frozen'), status: 'running', detail: '' } as WardenAnomaly;
    should(stillHangs({}, 'child', true, false)).be.false();
    should(stillHangs(episode({ told: true }), 'child', true, false)).be.true();
    should(stillHangs({ recoveryNotes: { child: { told: true } as never } }, 'child', true, false)).be.true();
    should(stillHangs({ recoveryNotes: { child: {} as never } }, 'child', true, false)).be.false();
    should(stillHangs({ lastAnomalies: [frozen] }, 'child', true, false)).be.true();
    for (const kind of ['sus_thinking', 'sus_subprocess'] as const)
      should(stillHangs({ lastAnomalies: [{ ...frozen, kind }] }, 'child', true, false)).be.true();
    should(stillHangs({ lastAnomalies: [{ ...frozen, kind: 'inbox_stuck' }] }, 'child', true, false)).be.false();
    should(stillHangs({ lastAnomalies: [frozen] }, 'other', true, false)).be.false();
    // Stopped: over, but for the Warden's own stop, which is news.
    should(stillHangs({ ...episode({ told: true }), lastAnomalies: [frozen] }, 'child', false, false)).be.false();
    should(stillHangs({}, 'child', false, true)).be.true();
    should(stillHangs({}, 'child', true, true)).be.false();
    const refs = [
      hangRef('a1', true),
      hangRef('a1', false),
      `kid:${hangRef('a1', false)}`,
      'warden-lead-report.died.a1',
    ];
    should(refs.map(refTellsOfStop)).eql([true, false, false, false]);
    should(refs.map(refTellsOfHang)).eql([false, true, true, false]);
  });
});

describe('whether what was told of a ferret still holds', () => {
  const ask = async (found: string | undefined, whole: boolean, ofStop = false): Promise<boolean> =>
    await hangsNow({ read: async () => ({}) }, {
      get: async () => (found === undefined ? undefined : { state: found }),
      rosterComplete: async () => whole,
    } as never)('child', hangRef('a1', ofStop));

  it('should not take a ferret for gone while the records are still read', async () => {
    await should(ask(undefined, false)).be.rejected();
    should(await ask(undefined, true)).be.false();
    should(await ask('working', false)).be.false();
  });

  it('should keep the news of the Warden’s own stop until it runs again', async () => {
    should(await ask('stopped', true, true)).be.true();
    should(await ask('stopped', true, false)).be.false();
    should(await ask('working', true, true)).be.false();
  });
});

describe('a hang that only its mark knows of, as just after a restart', () => {
  it('should still hold while the ferret runs, and never for one that does not', () => {
    should([stillHangs({}, 'child', true, false, true), stillHangs({}, 'child', true, false)]).eql([true, false]);
    should(stillHangs({}, 'child', false, false, true)).be.false();
  });
});

describe('a sweep that sees a frozen ferret', () => {
  const under = (id: string, parent: string | undefined, more: object = {}) => {
    const base = session({ id });
    return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) }, ...more };
  };
  const frozen = { frozenAt: at(-10) };
  const world = (parent: string | undefined, state: object = {}, outcome: 'pending' | 'unsent' = 'pending') => {
    const subject = harness({
      config: enabled({ layers: { jev: false, llm: false } }),
      fleet: [under('child', parent, frozen), under('boss', undefined)],
      state,
    });
    const asked: LeadRequest[] = [];
    Object.assign(subject.ports, {
      lead: async (request: LeadRequest) => {
        asked.push(request);
        return outcome;
      },
    });
    return Object.assign(subject, { asked });
  };

  it('should put nothing before the owner while the ladder has the case, and take back what stood there', async () => {
    const subject = world('boss', episode({ told: true }));
    subject.seedBoard('child', [escalated('agent_frozen')]);
    await subject.service.run({ force: false });
    should(subject.raises).eql([]);
    should(subject.asked).eql([]);
    should(subject.resolved).match([{ sessionId: 'child', sourceRef: 'warden:ask:agent_frozen' }]);
  });

  it('should remember that the owner was told of it before, so the same hang buzzes once', async () => {
    const key = 'child|warden:ask:agent_frozen';
    const subject = world(undefined, { ...episode({ told: true }), notified: { [key]: at(-5) } });
    await subject.service.run({ force: false });
    should(subject.raises).eql([]);
    should(subject.state().notified).eql({ [key]: at(-5) });
  });

  it('should tell the lead first where the ladder has not touched it, and give the owner nothing', async () => {
    const subject = world('boss');
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });
    should(subject.raises).eql([]);
    should(new Set(subject.asked.map(each => each.causeKey)).size).equal(1);
    should(subject.asked[0]).containDeep({ sessionId: 'child', cause: { kind: 'unanswered', untouched: true } });

    // Its lead ended: the teller still has the case and ends it with its own one notice, so there is none beside it.
    subject.setFleet([under('child', 'boss', frozen), { ...under('boss', undefined), state: { status: 'completed' } }]);
    await subject.service.run({ force: false });
    should(subject.raises).eql([]);
  });

  it('should keep the owner’s item while nobody saw life, though it has no flag, and take it back after', async () => {
    const key = 'child|warden:ask:agent_frozen';
    for (const stands of [true, false, 'unread'] as const) {
      const subject = world(undefined, { notified: { [key]: at(-5) } });
      const seen: string[] = [];
      Object.assign(subject.ports, {
        hangs: {
          seen: async (ferret: string) => void seen.push(ferret),
          told: async () => false,
          stands: async () => {
            if (stands === 'unread') throw new Error('not read');
            return stands;
          },
        },
      });
      subject.setFleet([under('child', undefined), under('boss', undefined)]);
      subject.seedBoard('child', [escalated('agent_frozen')]);
      await subject.service.run({ force: false });
      should(subject.resolved).have.length(stands === false ? 1 : 0);
      should(Object.keys(subject.state().notified ?? {})).eql(stands === false ? [] : [key]);
      should(seen).eql([]);
      subject.setFleet([under('child', undefined, frozen), under('boss', undefined)]);
      await subject.service.run({ force: false });
      should(seen).eql(['child']);
    }
  });

  it('should leave a hang with the teller that told it, also after a restart and with its lead gone', async () => {
    const subject = world(undefined);
    Object.assign(subject.ports, {
      hangs: { seen: async () => undefined, told: async () => true, stands: async () => true },
    });
    await subject.service.run({ force: false });
    should(subject.asked).have.length(1);
    should(subject.raises).eql([]);
  });

  it('should tell the owner, once, where no lead is above it or the word could not be kept', async () => {
    for (const subject of [world(undefined), world('boss', {}, 'unsent')]) {
      await subject.service.run({ force: false });
      should(subject.raises.map(each => each.request.anomalyKind)).eql(['agent_frozen']);
    }
  });
});
