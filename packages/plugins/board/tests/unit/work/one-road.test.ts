import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskId } from '../../../contract/index.ts';
import {
  oneRoad,
  ROAD_UNREAD_MS,
  ROAD_WAIT_MS,
  type RoadEnd,
  type RoadPorts,
  type RoadWord,
} from '../../../daemon/lib/work/one-road.ts';

/** Nova and Sky work for Lumen, and Lumen for Ada; Sol has no lead. Made-up names. The stories and the messages outlive a restart, nothing else does. */
const LEAD: Readonly<Record<string, string>> = { nova: 'lumen', sky: 'lumen', lumen: 'ada' };
const SINCE = '2026-12-24T10:00:00.000Z';

const world = () => {
  const stories: { task: string; text: string; at: number; key: string }[] = [];
  const messages = new Set<string>();
  const told: string[] = [];
  const started: string[] = [];
  const left: string[] = [];
  const warned: string[] = [];
  const state = {
    now: Date.parse(SINCE) + 60_000,
    /** Cannot hear: gone, or stopped by a person or a limit. */
    deaf: new Set<string>(),
    /** Ended by itself. */
    ended: new Set<string>(),
    /** Was in a turn when it was told, and still is. */
    busy: new Set<string>(),
    /** Looks as if it hears, and does not start. */
    fails: new Set<string>(),
    done: new Set<string>(),
    storeBusy: false,
    /** Who hears news of a ferret's work when that is not the ferret itself; an entry with no ferret is nobody. */
    hearerOf: new Map<string, string | undefined>(),
    crash: false,
  };
  const ports: RoadPorts = {
    hears: async (ferret, beyond) => {
      const from = beyond ? LEAD[ferret] : ferret;
      if (from === undefined) return undefined;
      return state.hearerOf.has(from) ? state.hearerOf.get(from) : from;
    },
    nameOf: async ferret => ferret.toUpperCase(),
    deaf: async (ferret, asItIs) => state.deaf.has(ferret) || (asItIs && state.ended.has(ferret)),
    notedAt: async (task, text, since) =>
      stories.find(each => each.task === task && each.text === text && each.at >= Date.parse(since))?.at,
    note: async (task, text, key) => {
      if (!stories.some(each => each.key === key)) stories.push({ task, text, at: state.now, key });
    },
    readAt: async (ferret, at) => (state.busy.has(ferret) ? undefined : at),
    tell: async (ferret, text, key, { start }) => {
      if (state.crash) throw new Error('the program ended here');
      if (state.deaf.has(ferret) || state.fails.has(ferret) || (!start && state.ended.has(ferret))) return 'stopped';
      if (messages.has(`${ferret} ${key}`)) return undefined;
      messages.add(`${ferret} ${key}`);
      if (state.ended.delete(ferret)) started.push(ferret);
      told.push(`${ferret}: ${text}`);
      return undefined;
    },
    now: () => state.now,
    warn: message => void warned.push(message),
  };
  const word = (ferret = 'nova', task = 'F1', since = SINCE): RoadWord => ({
    task: task as TaskId,
    key: `result:${task}:${since}`,
    since,
    ferret,
    what: 'the owner does not have the result yet',
    line: `say ${task}`,
    leadLine: async name => `say ${task} for ${name}`,
    settled: async () => state.done.has(task),
    leave: async () => {
      if (state.storeBusy) throw new Error('the store is busy');
      left.push(task);
    },
  });
  /** One look of a road, for these words. */
  const look = async (road: ReturnType<typeof oneRoad>, ...words: readonly RoadWord[]): Promise<readonly RoadEnd[]> => {
    const ends = await road(words);
    return words.map(each => ends.get(each.key) as RoadEnd);
  };
  const later = (ms: number): void => {
    state.now += ms;
  };
  return { state, ports, stories, told, started, left, warned, word, look, later };
};

describe('the one road', () => {
  it('should tell the one ferret that hears once, and leave it on the task when it did nothing in ten minutes: nobody above it is told', async () => {
    const w = world();
    const road = oneRoad(w.ports);
    for (let at = 0; at < 5; at += 1) should(await w.look(road, w.word())).eql(['waiting']);
    should(w.told).eql(['nova: say F1']);
    w.later(ROAD_WAIT_MS - 1);
    should(await w.look(road, w.word())).eql(['waiting']);
    should([w.told, w.left]).eql([['nova: say F1'], []]);
    w.later(1);
    should(await w.look(road, w.word())).eql(['left']);
    should([w.told, w.left, w.started, w.warned]).eql([['nova: say F1'], ['F1'], [], []]);
    should(w.stories.map(each => each.text)).eql([
      'told NOVA: the owner does not have the result yet',
      'no ferret did it, so it stands here: the owner does not have the result yet',
    ]);
    // Once is once: neither a later look nor a restart puts it there again, also when the owner has read it since.
    should(await w.look(oneRoad(w.ports), w.word())).eql(['settled']);
    should(w.left).have.length(1);
    // Neither its lead nor the lead of that one hears it, at any look after.
    w.later(3 * ROAD_WAIT_MS);
    should(await w.look(oneRoad(w.ports), w.word())).eql(['settled']);
    should(w.told).have.length(1);
  });

  describe('a word to be read that nobody could hear', () => {
    const later = (w: ReturnType<typeof world>, ferret = 'nova'): RoadWord => ({
      ...w.word(ferret),
      onlyToRead: true,
      saidLater: true,
    });
    const looks = async (w: ReturnType<typeof world>, times: number, word = later(w)): Promise<readonly RoadEnd[]> => {
      const ends: RoadEnd[] = [];
      const road = oneRoad(w.ports);
      for (let at = 0; at < times; at += 1) {
        w.later(60_000);
        ends.push(...(await w.look(road, word)));
      }
      return ends;
    };

    it('should be left on the task, and be told once when its ferret can hear, a restart in between or not', async () => {
      const w = world();
      w.state.deaf.add('nova');
      should(await looks(w, 4)).eql(['left', 'waiting', 'waiting', 'waiting']);
      should([w.told, w.left]).eql([[], ['F1']]);
      w.state.deaf.delete('nova');
      should(await looks(w, 2)).eql(['waiting', 'settled']);
      should(await looks(w, 3)).eql(['settled', 'settled', 'settled']);
      should(w.told).eql(['nova: say F1']);
      should(w.left).have.length(1);
      should(w.stories.map(each => each.text)).eql([
        'no ferret did it, so it stands here: the owner does not have the result yet',
        'told NOVA: the owner does not have the result yet; nobody could hear it before',
      ]);
    });

    it('should wait for its one hearer, and tell nobody above it meanwhile, however long that is', async () => {
      const w = world();
      w.state.deaf.add('nova');
      should(await looks(w, 4)).eql(['left', 'waiting', 'waiting', 'waiting']);
      should(w.told).be.empty();
      w.state.deaf.delete('nova');
      should(await looks(w, 2)).eql(['waiting', 'settled']);
      should(w.told).eql(['nova: say F1']);
    });

    it('should not count as told while a message comes back unread, and use up nothing by it', async () => {
      const w = world();
      w.state.fails.add('nova');
      should(await looks(w, 5)).eql(['waiting', 'left', 'waiting', 'waiting', 'waiting']);
      should([w.told, w.left]).eql([[], ['F1']]);
      should(w.stories).have.length(1);
      w.state.fails.delete('nova');
      should(await looks(w, 2)).eql(['waiting', 'settled']);
      should(w.told).eql(['nova: say F1']);
    });

    it('should ask for the ferret that hears it: a helper that runs under a lead that does not is told nothing', async () => {
      const w = world();
      w.state.hearerOf.set('kid', 'sol');
      w.state.deaf.add('sol');
      should(await looks(w, 4, later(w, 'kid'))).eql(['left', 'waiting', 'waiting', 'waiting']);
      should(w.told).be.empty();
      w.state.deaf.delete('sol');
      should(await looks(w, 2, later(w, 'kid'))).eql(['waiting', 'settled']);
      should(w.told).eql(['sol: say F1 for KID']);
    });

    it('should be told to the ferret the rule names now, and to nobody else, when that changed since', async () => {
      const w = world();
      w.state.deaf.add('nova');
      await looks(w, 2);
      // Nova now works for Lumen, which is the one that hears for it: that one is told, once, and Nova never.
      w.state.hearerOf.set('nova', 'lumen');
      should(await looks(w, 2)).eql(['waiting', 'settled']);
      w.state.deaf.delete('nova');
      should(await looks(w, 2)).eql(['settled', 'settled']);
      should(w.told).eql(['lumen: say F1 for NOVA']);
    });

    it('should start nobody for it, and be over when the question is', async () => {
      const w = world();
      w.state.deaf.add('nova');
      await looks(w, 1);
      w.state.deaf.delete('nova');
      w.state.ended.add('nova');
      should(await looks(w, 2)).eql(['waiting', 'waiting']);
      should([w.told, w.started]).eql([[], []]);
      w.state.done.add('F1');
      should(await looks(w, 1)).eql(['settled']);
    });
  });

  it('should start none for a mere line: one that ended by itself and hears it is not started, and it stands on the task', async () => {
    const w = world();
    w.state.ended.add('nova');
    const line = (): RoadWord => ({ ...w.word(), startsNobody: true });
    should(await w.look(oneRoad(w.ports), line())).eql(['left']);
    should([w.told, w.started, w.left]).eql([[], [], ['F1']]);
    const runs = world();
    const quiet = oneRoad(runs.ports);
    await runs.look(quiet, { ...runs.word(), startsNobody: true });
    runs.later(ROAD_WAIT_MS);
    should(await runs.look(quiet, { ...runs.word(), startsNobody: true })).eql(['left']);
    should([runs.told, runs.started]).eql([['nova: say F1'], []]);
  });

  it('should start one that ended by itself, once, and wait for it like for any other', async () => {
    const w = world();
    w.state.ended.add('nova');
    const road = oneRoad(w.ports);
    await w.look(road, w.word());
    w.state.ended.add('nova');
    should(await w.look(road, w.word())).eql(['waiting']);
    should(w.started).eql(['nova']);
    should(w.told).have.length(1);
  });

  it('should leave it on the task at once when its hearer cannot hear, and tell nobody above it in its place', async () => {
    const w = world();
    w.state.deaf.add('nova');
    should(await w.look(oneRoad(w.ports), w.word())).eql(['left']);
    should([w.told, w.left]).eql([[], ['F1']]);
    // Not even one that ended by itself above it is started for the word.
    const far = world();
    far.state.deaf.add('nova');
    far.state.ended.add('lumen').add('ada');
    should(await far.look(oneRoad(far.ports), far.word())).eql(['left']);
    should([far.told, far.started]).eql([[], []]);
  });

  it('should leave it on the task at the next look when the message to its hearer comes back unread, and ask nobody above it', async () => {
    const w = world();
    w.state.fails = new Set(['nova', 'lumen', 'ada']);
    const road = oneRoad(w.ports);
    should(await w.look(road, w.word())).eql(['waiting']);
    should(await w.look(road, w.word())).eql(['left']);
    should([w.told, w.left]).eql([[], ['F1']]);
    const none = world();
    none.state.fails.add('sol');
    const other = oneRoad(none.ports);
    should(await none.look(other, none.word('sol'))).eql(['waiting']);
    should(await none.look(other, none.word('sol'))).eql(['left']);
  });

  it('should leave it on the task at once when the rule names nobody, and ask again at each look while that cannot be known', async () => {
    const w = world();
    w.state.hearerOf.set('nova', undefined);
    should(await w.look(oneRoad(w.ports), w.word())).eql(['left']);
    should([w.told, w.left]).eql([[], ['F1']]);
    const unknown = world();
    let known = false;
    const road = oneRoad({
      ...unknown.ports,
      hears: async (ferret, beyond) => {
        if (!known) throw new Error('not all ferrets could be read yet');
        return await unknown.ports.hears(ferret, beyond);
      },
    });
    should(await unknown.look(road, unknown.word())).eql(['waiting']);
    should([unknown.told, unknown.left, unknown.warned.length]).eql([[], [], 1]);
    known = true;
    should(await unknown.look(road, unknown.word())).eql(['waiting']);
    should(unknown.told).eql(['nova: say F1']);
  });

  it('should leave it on the task at once when nobody can hear: gone with no lead, or stopped', async () => {
    const w = world();
    w.state.deaf.add('sol');
    should(await w.look(oneRoad(w.ports), w.word('sol'))).eql(['left']);
    const all = world();
    all.state.deaf = new Set(['nova']);
    should(await all.look(oneRoad(all.ports), all.word())).eql(['left']);
    should([w.told, all.told, w.left, all.left]).eql([[], [], ['F1'], ['F1']]);
  });

  it('should leave it when a ferret with no lead did nothing in its time', async () => {
    const w = world();
    const road = oneRoad(w.ports);
    await w.look(road, w.word('sol'));
    w.later(ROAD_WAIT_MS);
    should(await w.look(road, w.word('sol'))).eql(['left']);
  });

  it('should begin the ten minutes when the ferret can have read it, not while it lies in the queue of a long turn', async () => {
    const w = world();
    w.state.busy.add('nova');
    const road = oneRoad(w.ports);
    await w.look(road, w.word());
    w.later(ROAD_WAIT_MS * 1.5);
    should(await w.look(road, w.word())).eql(['waiting']);
    should(w.told).eql(['nova: say F1']);
    // Its turn ends here, and a new one that begins later does not begin the time again.
    const readAt = w.state.now;
    const ended = { ...w.ports, readAt: async () => readAt };
    const after = oneRoad(ended);
    should(await w.look(after, w.word())).eql(['waiting']);
    w.later(ROAD_WAIT_MS - 1);
    should(await w.look(after, w.word())).eql(['waiting']);
    should(w.told).have.length(1);
    w.later(1);
    should(await w.look(after, w.word())).eql(['left']);
    should([w.told, w.left]).eql([['nova: say F1'], ['F1']]);
  });

  it('should wait an hour at most for a turn that never ends', async () => {
    const w = world();
    w.state.busy.add('nova');
    const road = oneRoad(w.ports);
    await w.look(road, w.word());
    w.later(ROAD_UNREAD_MS - 1);
    await w.look(road, w.word());
    should(w.told).have.length(1);
    w.later(1);
    should(await w.look(road, w.word())).eql(['left']);
    should([w.told.length, w.left]).eql([1, ['F1']]);
  });

  it('should not begin the time again when the ferret begins one turn after another', async () => {
    const w = world();
    let turn = w.state.now;
    const road = oneRoad({ ...w.ports, readAt: async () => turn });
    await w.look(road, w.word());
    await w.look(road, w.word());
    w.later(ROAD_WAIT_MS);
    turn = w.state.now;
    should(await w.look(road, w.word())).eql(['left']);
    should([w.told.length, w.left]).eql([1, ['F1']]);
  });

  it('should send what is due for one ferret as one message: one start for many results, one word to one lead', async () => {
    const w = world();
    w.state.ended.add('nova');
    const road = oneRoad(w.ports);
    await w.look(road, w.word('nova', 'F1'), w.word('nova', 'F2'), w.word('sky', 'F3'));
    should(w.told).eql(['nova: There is more than one thing to look at:\n- say F1\n- say F2', 'sky: say F3']);
    should(w.started).eql(['nova']);
    w.later(ROAD_WAIT_MS);
    w.state.done.add('F2');
    should(await w.look(road, w.word('nova', 'F1'), w.word('nova', 'F2'), w.word('sky', 'F3'))).eql([
      'left',
      'settled',
      'left',
    ]);
    // Nobody above them is told: each task says by itself who was told, and that it stands there now.
    should(w.told).have.length(2);
    should(w.stories.map(each => each.task)).eql(['F1', 'F2', 'F3', 'F1', 'F3']);
    should(w.left).eql(['F1', 'F3']);
  });

  it('should send what is due for one hearer as one message, for the work of more than one ferret', async () => {
    const w = world();
    w.state.hearerOf.set('nova', 'lumen').set('sky', 'lumen');
    const road = oneRoad(w.ports);
    await w.look(road, w.word('nova', 'F1'), w.word('sky', 'F2'), w.word('lumen', 'F3'));
    should(w.told).eql([
      'lumen: There is more than one thing to look at:\n- say F1 for NOVA\n- say F2 for SKY\n- say F3',
    ]);
  });

  it('should say nothing more once it is done with, at any point', async () => {
    const w = world();
    const road = oneRoad(w.ports);
    w.state.done.add('F1');
    should(await w.look(road, w.word())).eql(['settled']);
    should(w.told).be.empty();
    w.state.done.clear();
    await w.look(road, w.word());
    w.later(ROAD_WAIT_MS);
    w.state.done.add('F1');
    should(await w.look(road, w.word())).eql(['settled']);
    should([w.told.length, w.left]).eql([1, []]);
  });

  it('should tell and start nobody twice over a restart, wherever it falls', async () => {
    const w = world();
    await w.look(oneRoad(w.ports), w.word());
    should(await w.look(oneRoad(w.ports), w.word())).eql(['waiting']);
    w.later(ROAD_WAIT_MS - 1);
    // After a restart the time is counted from the line in the story, not begun again.
    should(await w.look(oneRoad(w.ports), w.word())).eql(['waiting']);
    w.later(1);
    should(await w.look(oneRoad(w.ports), w.word())).eql(['left']);
    should(await w.look(oneRoad(w.ports), w.word())).eql(['settled']);
    should([w.told, w.left]).eql([['nova: say F1'], ['F1']]);
  });

  it('should leave it on the task after its time when the program ended between the line in the story and the message', async () => {
    const w = world();
    w.state.crash = true;
    should(await w.look(oneRoad(w.ports), w.word())).eql(['waiting']);
    should(w.warned).have.length(1);
    w.state.crash = false;
    const road = oneRoad(w.ports);
    should(await w.look(road, w.word())).eql(['waiting']);
    should(w.told).be.empty();
    w.later(ROAD_WAIT_MS);
    // The line says who was told: nobody else is asked in its place.
    should(await w.look(road, w.word())).eql(['left']);
    should([w.told, w.left]).eql([[], ['F1']]);
  });

  it('should tell of a new occasion on the same task again, whatever the story says of an older one', async () => {
    const w = world();
    const road = oneRoad(w.ports);
    await w.look(road, w.word());
    w.later(3 * ROAD_WAIT_MS);
    const again = w.word('nova', 'F1', new Date(w.state.now).toISOString());
    should(await w.look(road, again)).eql(['waiting']);
    should(w.told).eql(['nova: say F1', 'nova: say F1']);
  });

  it('should tell the hearer of a helper in the words for another, and nobody above that hearer', async () => {
    const w = world();
    w.state.hearerOf.set('mote', 'lumen');
    const road = oneRoad(w.ports);
    await w.look(road, w.word('mote'));
    w.later(ROAD_WAIT_MS);
    should(await w.look(road, w.word('mote'))).eql(['left']);
    should(w.told).eql(['lumen: say F1 for MOTE']);
    should(w.stories.map(each => each.text)).eql([
      'told LUMEN: the owner does not have the result yet',
      'no ferret did it, so it stands here: the owner does not have the result yet',
    ]);
  });

  it('should end words that are only to be read as soon as one ferret has them, and never wait for what it does', async () => {
    const w = world();
    const said = (ferret = 'nova'): RoadWord => ({ ...w.word(ferret), onlyToRead: true });
    const road = oneRoad(w.ports);
    should(await w.look(road, said())).eql(['waiting']);
    should(await w.look(road, said())).eql(['settled']);
    should(w.told).eql(['nova: say F1']);
    // Nova does not start: nobody above it has them in its place, and it stands on the task.
    const next = world();
    next.state.fails.add('nova');
    const other = oneRoad(next.ports);
    const word: RoadWord = { ...next.word(), onlyToRead: true };
    for (const end of ['waiting', 'left'] as const) should(await next.look(other, word)).eql([end]);
    should([next.told, next.left]).eql([[], ['F1']]);
  });

  it('should begin at the lead for a word that is not to be told to the ferret itself', async () => {
    const w = world();
    const road = oneRoad(w.ports);
    await w.look(road, { ...w.word('mote'), notItself: true });
    // A helper with no lead has none to begin at: the word stands on its task.
    should(w.told).be.empty();
    const mote = world();
    (mote.ports as { hears: RoadPorts['hears'] }).hears = async (ferret, beyond) =>
      beyond ? (ferret === 'mote' ? 'nova' : LEAD[ferret]) : ferret;
    const lead = oneRoad(mote.ports);
    await mote.look(lead, { ...mote.word('mote'), notItself: true });
    should(mote.told).eql(['nova: say F1 for MOTE']);
    // A ferret that hears for itself is passed over for its lead.
    await mote.look(lead, { ...mote.word('nova', 'F2'), notItself: true });
    should(mote.told[1]).equal('lumen: say F2 for NOVA');
  });

  it('should start nobody for a mere line: whoever hears it runs, else it stands on the task', async () => {
    const w = world();
    const line = (task = 'F1'): RoadWord => ({ ...w.word('nova', task), onlyToRead: true, startsNobody: true });
    const road = oneRoad(w.ports);
    await w.look(road, line());
    should([w.told, w.started]).eql([['nova: say F1'], []]);
    w.state.ended.add('nova');
    should(await w.look(road, line('F2'))).eql(['left']);
    should([w.told.length, w.started, w.left]).eql([1, [], ['F2']]);
  });

  it('should lose no words that are only to be read when the program ends while they go out', async () => {
    const w = world();
    const word: RoadWord = { ...w.word(), onlyToRead: true };
    w.state.crash = true;
    await w.look(oneRoad(w.ports), word);
    w.state.crash = false;
    should(w.stories).be.empty();
    const road = oneRoad(w.ports);
    should(await w.look(road, word)).eql(['waiting']);
    should(await w.look(road, word)).eql(['settled']);
    should(w.told).eql(['nova: say F1']);
  });

  it('should go to the task at once when no ferret can do anything about it', async () => {
    const w = world();
    should(await w.look(oneRoad(w.ports), { ...w.word(), forNobody: true })).eql(['left']);
    should([w.told, w.left]).eql([[], ['F1']]);
  });

  it('should hold back one word whose line cannot be written, and send the others', async () => {
    const w = world();
    const road = oneRoad({
      ...w.ports,
      note: async (task, text, key) => {
        if (task === 'F1') throw new Error('the store is busy');
        await w.ports.note(task, text, key);
      },
    });
    for (let look = 0; look < 3; look += 1)
      should(await w.look(road, w.word('nova', 'F1'), w.word('nova', 'F2'))).eql(['waiting', 'waiting']);
    // It is tried at every look, and the log says it once.
    should([w.told, w.warned.length]).eql([['nova: say F2'], 1]);
    const alone = world();
    const never = oneRoad({ ...alone.ports, note: async () => await Promise.reject(new Error('the store is busy')) });
    await alone.look(never, alone.word());
    should([alone.told, alone.warned.length]).eql([[], 1]);
  });

  it('should be asked again when it could not be put on the task, and hold back no other word', async () => {
    const w = world();
    w.state.deaf.add('sol');
    w.state.storeBusy = true;
    const road = oneRoad(w.ports);
    should(await w.look(road, w.word('sol', 'F1'), w.word('nova', 'F2'))).eql(['waiting', 'waiting']);
    should([w.told, w.warned.length]).eql([['nova: say F2'], 1]);
    w.state.storeBusy = false;
    should(await w.look(road, w.word('sol', 'F1'))).eql(['left']);
    should(w.left).eql(['F1']);
  });
});
