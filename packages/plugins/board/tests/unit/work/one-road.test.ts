import { describe, it } from 'bun:test';
import should from 'should';
import { oneRoad, ROAD_WAIT_MS, type RoadPorts, type RoadWord } from '../../../daemon/lib/work/one-road.ts';

/** Nova works for Lumen, and Lumen for Ada. Made-up names; the messages that went out outlive a restart, everything else is new after one. */
const ABOVE: Readonly<Record<string, readonly string[]>> = { nova: ['lumen', 'ada'], lumen: ['ada'], sol: [] };

const world = () => {
  const sent = new Map<string, number>();
  const told: string[] = [];
  const started: string[] = [];
  const left: string[] = [];
  const state = {
    now: 1_000_000,
    /** Cannot hear: gone, or stopped by a person or a limit. */
    deaf: new Set<string>(),
    /** Ended by itself. */
    ended: new Set<string>(),
    /** Takes the words and keeps no record of them. */
    loses: new Set<string>(),
    done: false,
    leaveFails: false,
    helperOf: new Map<string, string>(),
  };
  const ports: RoadPorts = {
    hears: async ferret => state.helperOf.get(ferret) ?? ferret,
    above: async ferret => ABOVE[ferret] ?? [],
    nameOf: async ferret => ferret.toUpperCase(),
    deaf: async ferret => state.deaf.has(ferret),
    sentAt: async (ferret, key) => sent.get(`${ferret} ${key}`),
    tell: async (ferret, words, key) => {
      if (state.deaf.has(ferret)) return 'stopped';
      if (state.ended.delete(ferret)) started.push(ferret);
      told.push(`${ferret}: ${words}`);
      if (!state.loses.has(ferret)) sent.set(`${ferret} ${key}`, state.now);
      return undefined;
    },
    now: () => state.now,
  };
  const word = (ferret = 'nova', key = 'result:1'): RoadWord => ({
    key,
    ferret,
    words: 'say it',
    leadWords: name => `say it for ${name}`,
    settled: async () => state.done,
    leave: async () => {
      if (state.leaveFails) throw new Error('the store is busy');
      left.push(key);
    },
  });
  return { state, ports, told, started, left, word, later: (ms: number) => void (state.now += ms) };
};

describe('the one road', () => {
  it('should tell a ferret that runs once, then its lead once, then leave it on the task', async () => {
    const w = world();
    const step = oneRoad(w.ports);
    for (let look = 0; look < 5; look += 1) should(await step(w.word())).equal('waiting');
    should(w.told).eql(['nova: say it']);
    w.later(ROAD_WAIT_MS - 1);
    should(await step(w.word())).equal('waiting');
    should(w.told).have.length(1);
    w.later(1);
    should(await step(w.word())).equal('waiting');
    should(await step(w.word())).equal('waiting');
    should(w.told).eql(['nova: say it', 'lumen: say it for NOVA']);
    should(w.left).be.empty();
    w.later(ROAD_WAIT_MS);
    should(await step(w.word())).equal('left');
    // The one further above is not asked as well: one lead, not all of them.
    should(w.told).have.length(2);
    should(w.left).eql(['result:1']);
    should(w.started).be.empty();
  });

  it('should start one that ended by itself, once, and wait for it like for any other', async () => {
    const w = world();
    w.state.ended.add('nova');
    const step = oneRoad(w.ports);
    should(await step(w.word())).equal('waiting');
    w.state.ended.add('nova');
    should(await step(w.word())).equal('waiting');
    should(w.started).eql(['nova']);
    should(w.told).have.length(1);
  });

  it('should go on to the nearest above that can hear, at once, when the ferret cannot', async () => {
    const w = world();
    w.state.deaf.add('nova');
    const step = oneRoad(w.ports);
    should(await step(w.word())).equal('waiting');
    should(w.told).eql(['lumen: say it for NOVA']);
    const far = world();
    far.state.deaf = new Set(['nova', 'lumen']);
    far.state.ended.add('ada');
    should(await oneRoad(far.ports)(far.word())).equal('waiting');
    should(far.told).eql(['ada: say it for NOVA']);
    should(far.started).eql(['ada']);
  });

  it('should leave it on the task at once when nobody can hear: gone with no lead, or all of them stopped', async () => {
    const w = world();
    w.state.deaf.add('sol');
    should(await oneRoad(w.ports)(w.word('sol'))).equal('left');
    const all = world();
    all.state.deaf = new Set(['nova', 'lumen', 'ada']);
    should(await oneRoad(all.ports)(all.word())).equal('left');
    should([w.told, all.told, w.left, all.left]).eql([[], [], ['result:1'], ['result:1']]);
  });

  it('should leave it when a ferret with no lead did nothing in its time', async () => {
    const w = world();
    const step = oneRoad(w.ports);
    should(await step(w.word('sol'))).equal('waiting');
    w.later(ROAD_WAIT_MS);
    should(await step(w.word('sol'))).equal('left');
  });

  it('should say nothing more once it is done with, at any point', async () => {
    const w = world();
    const step = oneRoad(w.ports);
    w.state.done = true;
    should(await step(w.word())).equal('settled');
    should(w.told).be.empty();
    w.state.done = false;
    await step(w.word());
    w.later(ROAD_WAIT_MS);
    w.state.done = true;
    should(await step(w.word())).equal('settled');
    should(w.told).have.length(1);
    should(w.left).be.empty();
  });

  it('should tell and start nobody twice over a restart, wherever it falls', async () => {
    const w = world();
    await oneRoad(w.ports)(w.word());
    should(await oneRoad(w.ports)(w.word())).equal('waiting');
    w.later(ROAD_WAIT_MS);
    // The nearer lead cannot hear, so the one above it is told; after the restart the nearer one runs again and is not told as well.
    w.state.deaf.add('lumen');
    await oneRoad(w.ports)(w.word());
    w.state.deaf.delete('lumen');
    should(await oneRoad(w.ports)(w.word())).equal('waiting');
    should(w.told).eql(['nova: say it', 'ada: say it for NOVA']);
    w.later(ROAD_WAIT_MS);
    should(await oneRoad(w.ports)(w.word())).equal('left');
    should(w.told).have.length(2);
  });

  it('should count words that no list of messages holds from when they went out, and forget them at the end', async () => {
    const w = world();
    w.state.loses = new Set(['nova', 'lumen']);
    const step = oneRoad(w.ports);
    for (let look = 0; look < 3; look += 1) should(await step(w.word())).equal('waiting');
    w.later(ROAD_WAIT_MS);
    for (let look = 0; look < 3; look += 1) should(await step(w.word())).equal('waiting');
    should(w.told).have.length(2);
    w.later(ROAD_WAIT_MS);
    should(await step(w.word())).equal('left');
    // Another occasion of the same ferret is told of its own.
    should(await step(w.word('nova', 'result:2'))).equal('waiting');
    should(w.told).have.length(3);
  });

  it('should tell the lead of a helper as the ferret itself, and then the one above that lead', async () => {
    const w = world();
    w.state.helperOf.set('mote', 'lumen');
    const step = oneRoad(w.ports);
    await step(w.word('mote'));
    w.later(ROAD_WAIT_MS);
    await step(w.word('mote'));
    should(w.told).eql(['lumen: say it', 'ada: say it for LUMEN']);
  });

  it('should be asked again when it could not be put on the task', async () => {
    const w = world();
    w.state.deaf.add('sol');
    w.state.leaveFails = true;
    const step = oneRoad(w.ports);
    await should(step(w.word('sol'))).be.rejectedWith('the store is busy');
    w.state.leaveFails = false;
    should(await step(w.word('sol'))).equal('left');
    should(w.left).eql(['result:1']);
  });
});
