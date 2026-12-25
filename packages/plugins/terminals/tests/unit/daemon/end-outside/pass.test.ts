import { describe, it } from 'bun:test';
import should from 'should';
import { CleanUpPasses, MAX_LEADS, type Parent, type PassLineage } from '../../../../daemon/lib/end-outside/pass.ts';

const T0 = Date.parse('2026-12-25T03:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString() as never;
const HOUR = 3_600_000;

const person: Parent = { kind: 'person' };
const by = (ferret: string): Parent => ({ kind: 'ferret', ferret });

/** a1 was started by lead, lead by boss, boss by a person; w1 by a person; w2 by a1. */
const PARENTS: Record<string, Parent> = {
  a1: by('lead'),
  lead: by('boss'),
  boss: person,
  w1: person,
  w2: by('a1'),
};

function rig(
  parents: Record<string, Parent> = PARENTS,
  running: Record<string, boolean | undefined> = { a1: true, w2: true },
) {
  let wall = T0;
  let mono = 1_000;
  const changes: string[] = [];
  const lineage: PassLineage = {
    parentOf: async ferret => parents[ferret] ?? { kind: 'unknown' },
    runs: async ferret => running[ferret],
    othersRunning: async () => 3,
  };
  const passes = new CleanUpPasses(lineage, { wallMs: () => wall, monoMs: () => mono }, ferret => changes.push(ferret));
  return {
    passes,
    changes,
    parents,
    // both clocks move together, as time does
    advance: (ms: number) => {
      wall += ms;
      mono += ms;
    },
    setWall: (ms: number) => (wall = ms),
  };
}

describe('clean-up pass: giving one', () => {
  it('gives a pass to a moment inside 24 hours, with nothing ended yet, and says the ferret changed', async () => {
    const { passes, changes } = rig();
    const answer = await passes.give('a1', { until: at(T0 + 2 * HOUR) });
    should(answer.result).equal('given');
    should(passes.active('a1')).containEql({ otherFerrets: false, ended: 0 });
    should(changes).eql(['a1']);
  });

  it('refuses a moment that has passed, and one more than 24 hours ahead, with a sentence', async () => {
    const { passes } = rig();
    should(await passes.give('a1', { until: at(T0 - 1) })).containEql({ result: 'refused', why: 'past' });
    should(await passes.give('a1', { until: at(T0 + 24 * HOUR + 1) })).containEql({
      result: 'refused',
      why: 'too-long',
    });
    should(passes.active('a1')).be.undefined();
  });

  it('names a ferret only together with the tick for other ferrets', async () => {
    const { passes } = rig();
    should(await passes.give('a1', { until: at(T0 + HOUR), named: ['w1'] })).containEql({ why: 'named-without-tick' });
    should((await passes.give('a1', { until: at(T0 + HOUR), otherFerrets: true, named: ['w1'] })).result).equal(
      'given',
    );
  });

  it("never lets the ferret's own lead, or its lead's lead, be named", async () => {
    const { passes } = rig();
    for (const lead of ['lead', 'boss'])
      should(await passes.give('a1', { until: at(T0 + HOUR), otherFerrets: true, named: [lead] })).containEql({
        result: 'refused',
        why: 'own-lead',
      });
  });

  it('a ferret that does not run, or does not exist, gets no pass; one whose state cannot be read gets none now', async () => {
    const { passes } = rig(PARENTS, { a1: false, w2: true, x: undefined });
    should(await passes.give('a1', { until: at(T0 + HOUR) })).containEql({ why: 'not-running' });
    should(await passes.give('ghost', { until: at(T0 + HOUR) })).containEql({ why: 'lineage-unknown' });
    should(await passes.give('x', { until: at(T0 + HOUR) })).containEql({ why: 'lineage-unknown' });
  });

  it('is refused when who started the ferret (or one of its leads) is unknown: the lead protection never fails open', async () => {
    const { passes } = rig({ ...PARENTS, lead: { kind: 'unknown' } });
    should(await passes.give('a1', { until: at(T0 + HOUR), otherFerrets: true })).containEql({
      why: 'lineage-unknown',
    });
    should(passes.active('a1')).be.undefined();
  });

  it(`follows a chain of ${MAX_LEADS} leads to its end, and a longer one is unknown, never cut silently`, async () => {
    const chain = (length: number): Record<string, Parent> => {
      const parents: Record<string, Parent> = {};
      for (let index = 0; index < length; index += 1)
        parents[`f${index}`] = index === length - 1 ? person : by(`f${index + 1}`);
      return parents;
    };
    const fits = rig(chain(MAX_LEADS), { f0: true });
    should((await fits.passes.give('f0', { until: at(T0 + HOUR) })).result).equal('given');
    const tooLong = rig(chain(MAX_LEADS + 3), { f0: true });
    should(await tooLong.passes.give('f0', { until: at(T0 + HOUR) })).containEql({ why: 'lineage-unknown' });
  });
});

describe('clean-up pass: the clock', () => {
  it('is gone at its moment, checked on every use and not only by a timer', async () => {
    const { passes, changes, advance } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    advance(HOUR - 1);
    should(passes.active('a1')).not.be.undefined();
    advance(1);
    should(passes.active('a1')).be.undefined();
    should(changes).eql(['a1', 'a1']);
    should(await passes.covers('a1', [{ whose: 'left-over' }])).be.undefined();
  });

  it('a wall clock set back does not prolong it: the clock that never goes back ends it, the earlier end counts', async () => {
    const { passes, advance, setWall } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    advance(HOUR);
    setWall(T0); // somebody set the wall clock back to the moment it was given
    should(passes.active('a1')).be.undefined();
  });

  it('a wall clock set forward ends it too (the earlier end counts)', async () => {
    const { passes, setWall } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    setWall(T0 + HOUR + 1);
    should(passes.active('a1')).be.undefined();
  });

  it('using it never moves its moment', async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    const grant = await passes.covers('a1', [{ whose: 'left-over' }]);
    grant?.used(4);
    should(passes.active('a1')).containEql({ until: at(T0 + HOUR), ended: 4 });
  });

  it("counts on the pass the grant came from: after a replacement the new pass shows none of the old one's ends", async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    const grant = await passes.covers('a1', [{ whose: 'left-over' }]);
    await passes.give('a1', { until: at(T0 + 2 * HOUR) });
    grant?.used(3);
    should(passes.active('a1')).containEql({ ended: 0 });
  });

  it("names the leads of a ferret (its lead, its lead's lead) for the card, and nothing when the chain cannot be read", async () => {
    const made = rig();
    should([...((await made.passes.leadsOf('a1')) ?? [])]).eql(['lead', 'boss']);
    made.parents.lead = { kind: 'unknown' };
    should(await made.passes.leadsOf('a1')).be.undefined();
  });
});

describe('clean-up pass: what it covers', () => {
  const given = async (request: Parameters<CleanUpPasses['give']>[1], made = rig()) => {
    await made.passes.give('a1', request);
    return made.passes;
  };

  it("covers an ended ferret's leftovers and nothing else by default", async () => {
    const passes = await given({ until: at(T0 + HOUR) });
    should(await passes.covers('a1', [{ whose: 'left-over' }, { whose: 'left-over' }])).not.be.undefined();
    should(await passes.covers('a1', [{ whose: 'left-over' }, { whose: 'ferret', ferret: 'w2' }])).be.undefined();
  });

  it("never covers the person's own programs or anything unclear, whatever is ticked", async () => {
    const passes = await given({ until: at(T0 + HOUR), otherFerrets: true });
    should(await passes.covers('a1', [{ whose: 'person' }])).be.undefined();
    should(await passes.covers('a1', [{ whose: 'unclear' }])).be.undefined();
    should(await passes.covers('a1', [{ whose: 'left-over' }, { whose: 'person' }])).be.undefined();
  });

  it('with the tick covers a ferret another ferret started; one a person started only when named', async () => {
    const passes = await given({ until: at(T0 + HOUR), otherFerrets: true });
    should(await passes.covers('a1', [{ whose: 'ferret', ferret: 'w2' }])).not.be.undefined();
    should(await passes.covers('a1', [{ whose: 'ferret', ferret: 'w1' }])).be.undefined();
    const named = await given({ until: at(T0 + HOUR), otherFerrets: true, named: ['w1'] });
    should(await named.covers('a1', [{ whose: 'ferret', ferret: 'w1' }])).not.be.undefined();
  });

  it("never covers the ferret's own lead, even by the tick", async () => {
    const passes = await given({ until: at(T0 + HOUR), otherFerrets: true });
    should(await passes.covers('a1', [{ whose: 'ferret', ferret: 'lead' }])).be.undefined();
    should(await passes.covers('a1', [{ whose: 'ferret', ferret: 'boss' }])).be.undefined();
  });

  it('a ferret whose start cannot be read is not covered (unknown is not "a person started it")', async () => {
    const made = rig();
    const passes = await given({ until: at(T0 + HOUR), otherFerrets: true, named: ['w1'] }, made);
    made.parents.w2 = { kind: 'unknown' };
    should(await passes.covers('a1', [{ whose: 'ferret', ferret: 'w2' }])).be.undefined();
    made.parents.lead = { kind: 'unknown' };
    should(await passes.covers('a1', [{ whose: 'left-over' }])).be.undefined();
  });

  it("covers nothing when there are no rows, and nothing for a ferret that holds no pass (one ferret's pass is not another's)", async () => {
    const passes = await given({ until: at(T0 + HOUR) });
    should(await passes.covers('a1', [])).be.undefined();
    should(await passes.covers('w2', [{ whose: 'left-over' }])).be.undefined();
  });
});

describe('clean-up pass: Stop has to stop (the grant is asked again before every signal)', () => {
  it('holds while the same pass stands', async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    should((await passes.covers('a1', [{ whose: 'left-over' }]))?.holds()).be.true();
  });

  it('is false the moment it is taken back between two rows', async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    const grant = await passes.covers('a1', [{ whose: 'left-over' }]);
    should(grant?.holds()).be.true();
    passes.remove('a1');
    should(grant?.holds()).be.false();
  });

  it('is false the moment its moment comes between two rows', async () => {
    const { passes, advance } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    const grant = await passes.covers('a1', [{ whose: 'left-over' }]);
    advance(HOUR);
    should(grant?.holds()).be.false();
  });

  it('is false when a narrower pass replaced it', async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR), otherFerrets: true });
    const grant = await passes.covers('a1', [{ whose: 'ferret', ferret: 'w2' }]);
    await passes.give('a1', { until: at(T0 + HOUR) });
    should(grant?.holds()).be.false();
  });

  it('is false when the ferret ended', async () => {
    const { passes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    const grant = await passes.covers('a1', [{ whose: 'left-over' }]);
    passes.forget('a1');
    should(grant?.holds()).be.false();
  });
});

describe('clean-up pass: leaving', () => {
  it('is taken back on request, once, and ends with its ferret', async () => {
    const { passes, changes } = rig();
    await passes.give('a1', { until: at(T0 + HOUR) });
    should(passes.remove('a1')).equal('taken-back');
    should(passes.remove('a1')).equal('none');
    await passes.give('a1', { until: at(T0 + HOUR) });
    passes.forget('a1');
    should(passes.active('a1')).be.undefined();
    should(changes).eql(['a1', 'a1', 'a1', 'a1']);
  });

  it('shows how many other ferrets run, for the tick', async () => {
    const { passes } = rig();
    should(await passes.view('a1')).eql({ pass: null, othersRunning: 3 });
  });
});

describe('clean-up pass: nothing appears after Stop, after the ferret ended, or from an older press', () => {
  const slowGive = async (
    request: Parameters<CleanUpPasses['give']>[1],
    during: (passes: CleanUpPasses) => void | Promise<void>,
  ) => {
    const made = rig();
    let release: () => void = () => undefined;
    const waiting = new Promise<void>(resolve => (release = resolve));
    const result = made.passes.give('a1', request, async () => await waiting);
    await new Promise(resolve => setTimeout(resolve, 1));
    await during(made.passes);
    release();
    return { made, result: await result };
  };

  it('a take-back while the Security log line is written: no pass is set, and the give says so', async () => {
    const { made, result } = await slowGive({ until: at(T0 + HOUR) }, passes => void passes.remove('a1'));
    should(result).containEql({ result: 'refused', why: 'changed-meanwhile' });
    should(made.passes.active('a1')).be.undefined();
  });

  it('the ferret ends in that time: no pass is set', async () => {
    const { made, result } = await slowGive({ until: at(T0 + HOUR) }, passes => passes.forget('a1'));
    should(result).containEql({ why: 'changed-meanwhile' });
    should(made.passes.active('a1')).be.undefined();
  });

  it('two gives together: the later press wins, the earlier is refused', async () => {
    const made = rig();
    let releaseFirst: () => void = () => undefined;
    const first = made.passes.give(
      'a1',
      { until: at(T0 + HOUR) },
      async () => await new Promise<void>(resolve => (releaseFirst = resolve)),
    );
    await new Promise(resolve => setTimeout(resolve, 1));
    const second = await made.passes.give('a1', { until: at(T0 + 2 * HOUR), otherFerrets: true });
    should(second.result).equal('given');
    releaseFirst();
    should(await first).containEql({ result: 'refused', why: 'changed-meanwhile' });
    should(made.passes.active('a1')).containEql({ otherFerrets: true });
  });

  it('a give with nothing in its way sets the pass as ever', async () => {
    const { made, result } = await slowGive({ until: at(T0 + HOUR) }, () => undefined);
    should(result.result).equal('given');
    should(made.passes.active('a1')).not.be.undefined();
  });
});

describe('clean-up pass: a list that cannot be read is not zero', () => {
  it('says null, so the tick can say it could not be read', async () => {
    let wall = T0;
    const passes = new CleanUpPasses(
      { parentOf: async () => person, runs: async () => true, othersRunning: async () => undefined },
      { wallMs: () => wall, monoMs: () => wall },
      () => undefined,
    );
    should(await passes.view('a1')).eql({ pass: null, othersRunning: null });
    wall += 1;
  });
});
