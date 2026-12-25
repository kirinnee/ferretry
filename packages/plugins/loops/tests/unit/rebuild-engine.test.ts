import { describe, expect, it } from 'bun:test';
import { DEFAULT_REBUILD, REBUILD_BOOKS } from '../../contract/index.ts';
import { LEAD_MESSAGE_MAX } from '../../daemon/lib/rounds/lead-words.ts';
import { digestOf, facts, HEAD_0, SPEC } from '../support/rounds-facts.ts';
import { PROVED, type Play, playOut, act, type RebuildRig, rebuildRig, sha } from '../support/rebuild-rig.ts';

const seatsOf = (r: RebuildRig): string[] => r.fakes.seated.map(each => `${String(each.round)} ${each.slot}`);
const MINUTE = 60_000;

/** One review finds a proved fault in the named rounds; nobody finds anything in the others. */
const faultIn = (...rounds: number[]): Pick<Play, 'review'> => ({
  review: seat => ({ findings: rounds.includes(seat.round) && seat.slot === 'review:1:1' ? [PROVED] : [] }),
});

describe('a round that passes', () => {
  it('should pass a clean build with one builder, one review and no weighing by a ferret', async () => {
    const r = await rebuildRig();

    await playOut(r, {});

    expect(seatsOf(r)).toEqual(['1 builder', '1 review:1:1']);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.landed).toEqual([sha(1, 1)]);
    expect(r.fakes.results).toEqual([`F12 ${sha(1, 1)}`]);
    expect((await r.told()).at(-1)).toBe(`pass ${sha(1, 1)}`);
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should start nobody while the Board cannot say the words of the owner, and one builder with them once it can', async () => {
    const r = await rebuildRig();
    const words = r.fakes.ownerWords;
    r.fakes.ownerWords = async () => {
      throw new Error('the Board is not running');
    };

    await r.tick();
    await r.tick();

    expect(r.fakes.seated).toEqual([]);
    expect((await r.run())?.state).toBe('active');
    r.fakes.ownerWords = words;
    await r.tick();
    expect(seatsOf(r)).toEqual(['1 builder']);
    expect(r.fakes.seated[0]?.told[0]).toContain('Please refuse a blank name.');
  });

  it('should pass a round whose findings are only small notes', async () => {
    const r = await rebuildRig();

    await playOut(r, {
      ...faultIn(1),
      weigh: findings => ({
        places: findings.map(each => ({
          place: 'note',
          finding: each.id,
          why: 'nobody meets it',
          line: 'a small thing',
        })),
        earlier: [],
        keep: [],
      }),
    });

    expect(seatsOf(r)).toEqual(['1 builder', '1 review:1:1', '1 dampener']);
    expect((await r.run())?.state).toBe('passed');
  });

  it('should start every review seat of a risky task in one step, two makers for each area', async () => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'large', risk: 'high' });
    });
    await r.tick();
    await act(r, {});

    await r.tick();

    expect(r.fakes.live('review:').map(each => [each.slot, each.runtime])).toEqual([
      ['review:1:1', 'codex-review'],
      ['review:2:1', 'opus-review'],
      ['review:1:2', 'codex-review'],
      ['review:2:2', 'opus-review'],
      ['review:1:3', 'codex-review'],
      ['review:2:3', 'opus-review'],
    ]);
  });

  it('should run with the makers that are there and say so once', async () => {
    const r = await rebuildRig(
      fakes => {
        fakes.task = facts({ size: 'large', risk: 'high' });
      },
      { folder: '/work/lead', runtimes: { builder: 'b', reviewers: ['one'] }, loop: 'rebuild' },
    );

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.seated.filter(each => each.slot.startsWith('review:'))).toHaveLength(3);
    expect((await r.told()).filter(text => text.includes('reviewer runtime'))).toHaveLength(1);
  });

  it('should build a tiny task by its short plan, with one review', async () => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'tiny', risk: undefined, title: 'Say hello' });
    });

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
    expect(seatsOf(r)).toEqual(['1 builder', '1 review:1:1']);
    expect(r.fakes.ran).toEqual(['/loops/F12-g1: bun test packages/x']);
    expect(r.fakes.seated[0]?.told[0]).toContain('Say hello');
  });

  it('should stop, and say how the plan is written, when the plan is taken away from a running task', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.task = facts({ size: 'tiny', specMarkdown: undefined, specDigest: undefined, specApproved: false });

    await r.tick();

    expect(await r.run()).toMatchObject({ state: 'stopped' });
    expect((await r.run())?.reason).toContain('fy task spec --template tiny');
  });
});

describe('red checks', () => {
  it('should send the same builder back twice and pass when it is green then', async () => {
    const r = await rebuildRig(fakes => {
      fakes.red = commit => commit !== sha(1, 3);
    });

    await playOut(r, {});

    const [builder] = r.fakes.seated;
    expect(seatsOf(r)).toEqual(['1 builder', '1 review:1:1']);
    expect(builder?.told).toHaveLength(3);
    expect(builder?.told[1]).toContain('red on 11cc');
    expect(builder?.told[2]).toContain('LAST time');
    expect((await r.run())?.state).toBe('passed');
    expect((await r.book()).tries[0]?.sentBack).toBe(2);
  });

  it('should fail the round without any review when it is still red, and tell the next builder', async () => {
    const r = await rebuildRig(fakes => {
      fakes.red = commit => commit.startsWith('1');
    });

    await playOut(r, {});

    expect(seatsOf(r)).toEqual(['1 builder', '2 builder', '2 review:1:1']);
    expect(r.fakes.seated[1]?.told[0]).toContain('red on 13cc');
    expect((await r.run())?.state).toBe('passed');
  });

  it('should try the named tools first', async () => {
    const r = await rebuildRig(fakes => {
      fakes.tidies = true;
      fakes.red = commit => !commit.endsWith('d');
    });

    await playOut(r, {});

    expect(r.fakes.seated[0]?.told).toHaveLength(1);
    expect(r.fakes.landed).toEqual([`11${'d'.repeat(38)}`]);
  });

  it('should give the place to a fresh ferret when the builder cannot be woken', async () => {
    const r = await rebuildRig(fakes => {
      fakes.wakeRefused = 'its conversation is gone';
      fakes.red = commit => commit === sha(1, 1);
    });

    await playOut(r, {});

    expect(seatsOf(r)).toEqual(['1 builder', '1 builder', '1 review:1:1']);
    expect(r.fakes.seated[1]?.told[0]).toContain('red on 11cc');
    expect((await r.run())?.state).toBe('passed');
  });
});

describe('a round that fails', () => {
  it('should build everything again from the base, with one review that names the fault', async () => {
    const r = await rebuildRig();

    await playOut(r, { review: seat => (seat.round === 1 ? { findings: [PROVED] } : { closes: ['fnd-1'] }) });

    const second = r.fakes.seated.find(each => each.round === 2 && each.slot === 'builder');
    expect(second?.ferret).not.toBe(r.fakes.seated[0]?.ferret);
    expect(second?.told[0]).toContain('gone: a blank name writes a row');
    expect(second?.told[0]).toContain('the retry keeps its delay');
    expect((await r.book()).tries.map(each => each.base)).toEqual([HEAD_0, HEAD_0]);
    expect(r.fakes.resets).toEqual([1, 2]);
    expect((await r.run())?.state).toBe('passed');
  });

  it('should not pass while an old need is open that nobody spoke about', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, rounds: 2 };
    });

    await playOut(r, faultIn(1));

    expect(seatsOf(r)).toContain('2 dampener');
    expect((await r.run())?.state).toBe('tripped');
  });

  it('should let the weighing close an old need', async () => {
    const r = await rebuildRig();

    await playOut(r, {
      ...faultIn(1),
      weigh: (findings, unsettled) => ({
        places: findings.map(each => ({ place: 'need', finding: each.id, why: 'w', mustHold: 'm' })),
        earlier: unsettled.map(finding => ({ finding, gone: true, how: 'its test passes' })),
        keep: [],
      }),
    });

    expect((await r.run())?.state).toBe('passed');
    expect((await r.round())?.n).toBe(2);
  });

  it('should close a mechanical fault with the named tools, and only on green checks', async () => {
    const mechanical: Play['weigh'] = findings => ({
      places: findings.map(each => ({ place: 'need', finding: each.id, why: 'w', mustHold: 'm', mechanical: true })),
      earlier: [],
      keep: [],
    });
    const green = await rebuildRig(fakes => {
      fakes.tidies = true;
    });
    await playOut(green, { ...faultIn(1), weigh: mechanical });
    expect(green.fakes.landed).toEqual([`11${'d'.repeat(38)}`]);
    expect((await green.round())?.n).toBe(1);

    const red = await rebuildRig(fakes => {
      fakes.tidies = true;
      fakes.settings = { ...fakes.settings, rounds: 1 };
      fakes.red = commit => commit.endsWith('d');
    });
    await playOut(red, { ...faultIn(1), weigh: mechanical });
    expect((await red.run())?.state).toBe('tripped');
  });
});

describe('the late checks', () => {
  it('should ask both after the third failed round and give the new design to the next builder', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, rounds: 5 };
    });

    await playOut(r, {
      ...faultIn(1, 2, 3),
      redesign: 'new',
      weigh: (findings, old) => ({
        places: findings.map(each => ({ place: 'need', finding: each.id, why: 'w', mustHold: 'm' })),
        earlier: old.map(finding => ({ finding, gone: true, how: 'seen' })),
        keep: [],
      }),
    });

    expect(seatsOf(r).filter(each => /checkpointer|redesign/u.test(each))).toEqual(['3 checkpointer', '3 redesign']);
    const fourth = r.fakes.seated.find(each => each.round === 4 && each.slot === 'builder');
    expect(fourth?.told[0]).toContain('Refuse the name where it is read.');
    expect((await r.run())?.state).toBe('passed');
  });

  it('should stop and ask with the checkpointer’s own words, the same for the item, the Board line and the run', async () => {
    const r = await rebuildRig();

    await playOut(r, { ...faultIn(1, 2, 3), checkpoint: 'cannot-be-reached' });

    const words = 'The goal cannot be reached this way: the library cannot do it.';
    const run = await r.run();
    expect(run).toMatchObject({ state: 'tripped', reason: words });
    expect((await r.told()).at(-1)).toBe(words);
    expect((await r.now.all())[0]?.now).toEqual({ kind: 'ended', how: 'asked', words });
    expect(seatsOf(r)).not.toContain('3 redesign');
  });

  it('should go on without them when they never answer', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, thinkAfter: 1, rounds: 2 };
    });
    for (let look = 0; look < 40 && (await r.round())?.n !== 2; look += 1) {
      await r.tick();
      const late = r.fakes.live('checkpointer')[0] ?? r.fakes.live('redesign')[0];
      if (late === undefined) await act(r, faultIn(1));
      else r.fakes.advance(16 * MINUTE);
    }

    expect(seatsOf(r).filter(each => /checkpointer|redesign/u.test(each))).toEqual([
      '1 checkpointer',
      '1 checkpointer',
      '1 redesign',
      '1 redesign',
    ]);
    expect((await r.round())?.n).toBe(2);
  });

  it('should stop at the round limit and say what was still wrong, in plain words', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, rounds: 2 };
    });

    await playOut(r, { review: () => ({ findings: [PROVED] }) });

    const reason = (await r.run())?.reason ?? '';
    expect(reason).toContain('The round limit is used up.');
    expect(reason).toContain('still open');
    expect(reason).not.toMatch(/need|epoch|visit/u);
  });
});

describe('somebody who never comes back', () => {
  it('should replace one of six reviewers once, then end the round unfinished', async () => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'large', risk: 'high' });
    });
    await r.tick();
    await act(r, {});
    await r.tick();
    const silent: Play = { review: seat => (seat.slot === 'review:2:2' ? undefined : {}) };
    await act(r, silent);
    r.fakes.advance(46 * MINUTE);

    await r.tick();
    expect(r.fakes.live('review:').map(each => each.slot)).toEqual(['review:2:2']);
    expect(r.fakes.seated.filter(each => each.slot === 'review:2:2')).toHaveLength(2);
    r.fakes.advance(46 * MINUTE);
    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.round())?.n).toBe(2);
    expect((await r.told()).some(text => text.includes('was not finished'))).toBe(true);
  });

  it('should stop after two unfinished rounds', async () => {
    const r = await rebuildRig(fakes => {
      fakes.changesNothing = true;
    });

    await playOut(r, {});

    expect(await r.run()).toMatchObject({ state: 'tripped' });
    expect(seatsOf(r)).toEqual(['1 builder', '2 builder']);
  });

  it('should end the round when the builder’s time is over', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.advance(91 * MINUTE);

    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect(r.fakes.seated[0]?.state).toBe('ended');
  });
});

describe('waiting', () => {
  it('should take no time from a ferret that stands in the start line, and tell the lead once when it waits and once when it runs', async () => {
    const r = await rebuildRig(fakes => {
      fakes.line = 'memory';
    });
    for (let look = 0; look < 200; look += 1) {
      await r.tick();
      r.fakes.advance(MINUTE);
    }
    expect((await r.round())?.state).toBe('building');
    const [builder] = r.fakes.seated;
    if (builder !== undefined) builder.waitsFor = undefined;
    r.fakes.advance(80 * MINUTE);
    await r.tick();
    await r.tick();

    expect(builder?.state).toBe('live');
    const told = await r.told();
    expect(told.filter(text => text.includes('waits: it stands in line for memory'))).toHaveLength(1);
    expect(told.filter(text => text.includes('runs now'))).toHaveLength(1);
  });

  it('should give a fresh builder of a later turn its whole time after the start line', async () => {
    const r = await rebuildRig(fakes => {
      fakes.red = () => true;
      fakes.wakeRefused = 'its conversation is gone';
    });
    await r.tick();
    await act(r, {});
    r.fakes.line = 'memory, it is next';
    await r.tick();
    for (let minute = 0; minute < 200; minute += 5) {
      r.fakes.advance(5 * MINUTE);
      await r.tick();
    }
    const [fresh] = r.fakes.live('builder');
    if (fresh !== undefined) fresh.waitsFor = undefined;
    r.fakes.advance((DEFAULT_REBUILD.minutes.builder - 5) * MINUTE);
    await r.tick();

    expect((await r.round())?.n).toBe(1);
    expect(fresh?.state).toBe('live');
  });

  it('should wait for ever for room, and start then', async () => {
    const r = await rebuildRig(fakes => {
      fakes.refusal = { kind: 'waits', why: 'the login has nothing left' };
    });
    for (let look = 0; look < 30; look += 1) {
      await r.tick();
      r.fakes.advance(60 * MINUTE);
    }
    expect(r.fakes.seated).toEqual([]);
    r.fakes.refusal = undefined;

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
  });

  it('should start nobody while the brake is on', async () => {
    const r = await rebuildRig(fakes => {
      fakes.gateRefusal = 'all loops are halted';
    });
    await r.tick();

    expect(r.fakes.seated).toEqual([]);
    expect((await r.told()).join()).toContain('all loops are halted');
  });
});

describe('an error that waiting does not cure', () => {
  const minutes = async (r: RebuildRig, count: number): Promise<void> => {
    for (let index = 0; index < count; index += 1) {
      await r.tick();
      r.fakes.advance(MINUTE);
    }
  };

  it.each([
    [
      'the work folder',
      (r: RebuildRig) => {
        r.fakes.folderError = 'the disk is full';
      },
      'the work folder: the disk is full',
    ],
    [
      'the base',
      (r: RebuildRig) => {
        r.fakes.head = { ok: false, error: 'no commit' };
      },
      'the work folder: no commit',
    ],
    [
      'a start',
      (r: RebuildRig) => {
        r.fakes.refusal = { kind: 'error', why: 'no such program' };
      },
      'the start of the builder: no such program',
    ],
  ])('should say %s once and stop the loop after ten minutes', async (_name, breakIt, words) => {
    const r = await rebuildRig();
    breakIt(r);
    await minutes(r, 9);
    expect((await r.run())?.state).toBe('active');

    await minutes(r, 3);

    expect(await r.run()).toMatchObject({ state: 'stopped', reason: words });
    expect((await r.told()).filter(text => text.includes('tried again'))).toHaveLength(1);
  });

  it('should stop after ten minutes also when two of them take turns', async () => {
    const r = await rebuildRig();
    for (let index = 0; index < 13; index += 1) {
      r.fakes.folderError = index % 2 === 0 ? 'the disk is full' : undefined;
      r.fakes.refusal = { kind: 'error', why: 'no such program' };
      await minutes(r, 1);
    }

    expect((await r.run())?.state).toBe('stopped');
  });

  it('should give the next loop of the task its own ten minutes, also when a step of the stopped one was still under way', async () => {
    let busy: (() => Promise<void>) | undefined;
    const r = await rebuildRig(fakes => {
      const plain = fakes.tries.open;
      fakes.tries = {
        ...fakes.tries,
        open: async (run, base) => {
          await busy?.();
          return await plain(run, base);
        },
      };
      fakes.folderError = 'the disk is full';
    });
    // The lead stops the loop while its step waits for the folder, which then says no.
    busy = async () => {
      busy = undefined;
      await r.stop('enough');
    };
    await r.tick();
    expect((await r.run())?.state).toBe('stopped');

    r.fakes.advance(20 * MINUTE);
    await r.start('start-2');
    await r.tick();
    expect((await r.run())?.state).toBe('active');

    await minutes(r, 12);
    expect((await r.run())?.state).toBe('stopped');
  });

  it('should begin to count anew when it went well in between', async () => {
    const r = await rebuildRig();
    r.fakes.folderError = 'busy';
    await minutes(r, 9);
    r.fakes.folderError = undefined;
    await minutes(r, 1);
    r.fakes.folderError = 'busy';
    await minutes(r, 5);

    expect((await r.run())?.state).toBe('active');
  });

  it('should stop a loop whose book is damaged, and never read it as empty', async () => {
    const r = await rebuildRig();
    r.folder.plant(REBUILD_BOOKS, '{ not json', 'F12');

    await minutes(r, 12);

    expect(await r.run()).toMatchObject({ state: 'stopped' });
    expect(r.fakes.seated).toEqual([]);
  });

  it('should try to land a passed build for ten minutes and then pass it where it is', async () => {
    const r = await rebuildRig(fakes => {
      fakes.landError = 'the branch is checked out';
    });
    for (let look = 0; look < 4; look += 1) {
      await r.tick();
      await act(r, {});
    }
    expect((await r.run())?.state).toBe('active');

    await minutes(r, 12);

    expect((await r.run())?.state).toBe('passed');
  });
});

describe('the result of a pass', () => {
  const passes = async (r: RebuildRig): Promise<void> => {
    for (let look = 0; look < 4; look += 1) {
      await r.tick();
      await act(r, {});
    }
  };

  it('should be handed in before the loop ends, and again when the Board was not ready', async () => {
    const r = await rebuildRig(fakes => {
      fakes.resultError = 'not ready yet';
    });
    await passes(r);
    expect((await r.run())?.state).toBe('active');

    r.fakes.resultError = undefined;
    await r.tick();

    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.results).toEqual([`F12 ${sha(1, 1)}`]);
  });

  it('should never turn a pass into a stop', async () => {
    const r = await rebuildRig(fakes => {
      fakes.resultError = 'the Board is damaged';
    });
    await passes(r);
    r.fakes.advance(11 * MINUTE);
    await r.tick();

    expect((await r.run())?.state).toBe('passed');
    expect((await r.told()).filter(text => text.includes('the loop passes without it'))).toHaveLength(1);
    expect((await r.told()).filter(text => text.includes('the result item could not be shown'))).toEqual([
      expect.stringContaining('the Board is damaged'),
    ]);
  });
});

describe('a build that passed', () => {
  /** Judged good, and neither its branch nor its result item can be made. */
  const stuck = async (): Promise<RebuildRig> => {
    const r = await rebuildRig(fakes => {
      fakes.landError = 'the branch holds other work';
      fakes.resultError = 'the Board does not take it';
    });
    for (let look = 0; look < 4; look += 1) {
      await r.tick();
      await act(r, {});
    }
    expect((await r.book()).tries.at(-1)?.passed).toBe(true);
    return r;
  };

  it('should end as passed after ten minutes when both its branch and its result fail, and name both', async () => {
    const r = await stuck();
    for (let look = 0; look < 41; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }

    expect((await r.run())?.state).toBe('passed');
    const said = (await r.told()).filter(text => text.includes('the loop passes without it'));
    expect(said).toEqual([expect.stringMatching(/the branch holds other work.*the Board does not take it/u)]);
  });

  it.each<[string, (r: RebuildRig) => unknown]>([
    ['the deadline passes', r => (r.fakes.task = facts({ deadlineMs: 1 }))],
    [
      'the plan changes',
      r => (r.fakes.task = facts({ specMarkdown: `${SPEC}\nmore`, specDigest: digestOf(`${SPEC}\nmore`) })),
    ],
    ['the yes is taken back', r => (r.fakes.task = facts({ specApproved: false }))],
    ['the task is moved', r => (r.fakes.task = facts({ stage: 'built' }))],
    ['the task is gone', r => (r.fakes.task = undefined)],
    ['the lead is gone', r => r.fakes.leads.clear()],
  ])('should never become a stop when %s, also over a restart', async (_name, happens) => {
    const r = await stuck();
    happens(r);
    r.restart();
    await r.tick();
    expect((await r.run())?.state).toBe('active');
    r.fakes.advance(11 * MINUTE);
    await r.tick();

    expect((await r.run())?.state).toBe('passed');
  });

  it('should never become a stop because the clock ran on between two questions', async () => {
    const r = await stuck();
    let now = r.fakes.now;
    Object.defineProperty(r.fakes, 'now', { get: () => (now += MINUTE) });
    for (let look = 0; look < 15; look += 1) await r.tick();

    expect((await r.run())?.state).toBe('passed');
  });

  it('should still end when the lead stops it', async () => {
    const r = await stuck();
    await r.stop('enough');

    expect((await r.run())?.state).toBe('stopped');
  });
});

describe('the lead’s folder', () => {
  it('should say once how many files are not in the build', async () => {
    const r = await rebuildRig(fakes => {
      fakes.uncommitted = 3;
    });

    await playOut(r, { review: seat => (seat.round === 1 ? { findings: [PROVED] } : { closes: ['fnd-1'] }) });

    expect((await r.told()).filter(text => text.includes('3 files in your folder are not committed'))).toHaveLength(1);
  });
});

describe('an end from outside', () => {
  it.each<[string, (r: RebuildRig) => Promise<unknown> | unknown, string]>([
    ['the lead stops it', async r => await r.stop('enough'), 'stopped'],
    [
      'the plan changes',
      r => {
        r.fakes.task = facts({ specMarkdown: `${SPEC}\nmore`, specDigest: digestOf(`${SPEC}\nmore`) });
      },
      'stopped',
    ],
    [
      'the yes is taken back',
      r => {
        r.fakes.task = facts({ specApproved: false });
      },
      'stopped',
    ],
    [
      'the task is built elsewhere',
      r => {
        r.fakes.task = facts({ stage: 'built' });
      },
      'completed',
    ],
    ['the lead is gone', r => void r.fakes.leads.clear(), 'stopped'],
    [
      'the deadline passes',
      r => {
        r.fakes.task = facts({ deadlineMs: 1 });
      },
      'tripped',
    ],
  ])('should stop everybody it started when %s', async (_name, happens, state) => {
    const r = await rebuildRig();
    await r.tick();
    expect(r.fakes.live()).toHaveLength(1);

    await happens(r);
    await r.tick();

    expect((await r.run())?.state).toBe(state as never);
    expect(r.fakes.live()).toEqual([]);
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
    expect(r.fakes.stopped).not.toContain('fy-lead');
  });

  const OTHER_PLAN = SPEC.replace('Refuse a blank name.', 'Refuse a blank name and one that is too long.');
  it.each<[string, Parameters<typeof facts>[0], string]>([
    ['the task goes back to its plan', { stage: 'spec' }, 'F12 is spec'],
    [
      'another plan, as good as the first, takes its place',
      { specMarkdown: OTHER_PLAN, specDigest: digestOf(OTHER_PLAN) },
      'the plan changed: start the loop again on the new one',
    ],
  ])('should stop and say why when %s', async (_name, over, reason) => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.task = facts(over);

    await r.tick();

    expect(await r.run()).toMatchObject({ state: 'stopped', reason });
    expect(r.fakes.live()).toEqual([]);
  });

  it('should not commit a build while a helper of its builder still runs and will not stop, and go on once it is gone', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.live('builder')[0]?.ferret ?? '';
    await act(r, {});
    r.fakes.stubborn.add(builder);

    await r.tick();

    expect(r.fakes.live('review:')).toEqual([]);
    expect((await r.told()).filter(text => text.includes('trouble with the end of the builder'))).toHaveLength(1);
    r.fakes.stubborn.clear();
    await playOut(r, {});
    expect((await r.run())?.state).toBe('passed');
  });

  it('should stop a ferret that was just starting when the loop ended: nothing else knows it', async () => {
    const r = await rebuildRig();
    const { start } = r.fakes.loopFerrets;
    r.fakes.loopFerrets.start = async request => {
      const started = await start(request);
      const run = await r.run();
      if (run?.state === 'active')
        await r.ledger.decide(run, undefined, { state: 'stopped', reason: 'enough', at: r.fakes.now }, []);
      return started;
    };

    await r.tick();

    const [ferret] = r.fakes.seated;
    expect(ferret?.state).toBe('ended');
    expect(await r.rounds.roles('F12', 1)).toEqual([]);
    expect((await r.run())?.state).toBe('stopped');
  });

  it('should ask again to stop a ferret that did not, and keep its folder until then', async () => {
    const r = await rebuildRig();
    await r.tick();
    const ferret = r.fakes.seated[0]?.ferret ?? '';
    r.fakes.stubborn.add(ferret);
    await r.stop('enough');
    await r.tick();
    expect(r.fakes.closedFolders).toEqual([]);

    r.fakes.stubborn.clear();
    await r.tick();

    expect(r.fakes.live()).toEqual([]);
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should leave a run alone while the lead is not known yet', async () => {
    const r = await rebuildRig(fakes => {
      fakes.leads.clear();
      fakes.rosterComplete = false;
    });

    await r.tick();

    expect((await r.run())?.state).toBe('active');
    expect(r.fakes.seated).toEqual([]);
  });

  it('should go on from what was learned when the owner says "more rounds"', async () => {
    const r = await rebuildRig(fakes => {
      fakes.settings = { ...DEFAULT_REBUILD, rounds: 1 };
    });
    await playOut(r, faultIn(1));
    expect((await r.run())?.state).toBe('tripped');

    await r.start('start-2');
    await playOut(r, { review: () => ({ closes: ['fnd-1'] }) });

    const builder = r.fakes.seated.find(each => each.round === 2 && each.slot === 'builder');
    expect(builder?.told[0]).toContain('gone: a blank name writes a row');
    expect((await r.run())?.state).toBe('passed');
  });
});

describe('who still runs', () => {
  const risky = (fakes: RebuildRig['fakes']): void => {
    fakes.task = facts({ size: 'large', risk: 'high' });
  };
  /** The first review seat ends without a word every time; the other five go on reading. */
  const loseOne = async (r: RebuildRig, until: () => boolean): Promise<void> => {
    for (let look = 0; look < 12 && !until(); look += 1) {
      await r.tick();
      for (const seat of r.fakes.live('review:1:1')) seat.state = 'ended';
      r.fakes.advance(15_000);
    }
  };

  it('should stop everybody else of ended loops when one ferret cannot be stopped', async () => {
    const r = await rebuildRig(fakes => {
      risky(fakes);
      const plain = fakes.family.stop;
      fakes.family = {
        ...fakes.family,
        stop: async (ferret, reason, still) => {
          if (ferret.includes('review:1:1')) throw new Error('the terminal could not be killed');
          return await plain(ferret, reason, still);
        },
      };
    });
    await r.tick();
    await act(r, {});
    await r.tick();

    await r.stop('enough');
    await r.tick();

    expect(r.fakes.live().map(each => each.slot)).toEqual(['review:1:1']);
    expect(r.fakes.closedFolders).toEqual([]);
  });

  it('should start no builder in the folder while ferrets of the round before still work in it', async () => {
    let beside: string[] | undefined;
    const r = await rebuildRig(fakes => {
      risky(fakes);
      const plain = fakes.loopFerrets.start;
      fakes.loopFerrets = {
        ...fakes.loopFerrets,
        start: async request => {
          if (request.requestId.includes(':2:builder:')) beside ??= fakes.live().map(each => each.slot);
          return await plain(request);
        },
      };
    });
    await r.tick();
    await act(r, {});

    await loseOne(r, () => beside !== undefined);

    expect(beside).toEqual([]);
  });

  it('should not touch the folder, and stop the loop, when one of them cannot be stopped', async () => {
    const r = await rebuildRig(risky);
    await r.tick();
    await act(r, {});
    await r.tick();
    const stuck = r.fakes.live('review:2:2')[0]?.ferret ?? '';
    r.fakes.stubborn.add(stuck);
    await loseOne(r, () => r.fakes.seated.some(each => each.round === 2));

    r.fakes.advance(11 * MINUTE);
    await r.tick();

    expect(r.fakes.resets).toEqual([1]);
    expect(seatsOf(r).filter(each => each.startsWith('2'))).toEqual([]);
    expect(await r.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('cannot be stopped') });
  });
});

describe('what an ended loop leaves', () => {
  const KEPT = 'refs/ferretry/loops/F12/g1/try-1';

  it('should tell the lead once where a stopped build is kept, also after a restart, and nothing of a pass', async () => {
    const r = await rebuildRig(fakes => {
      fakes.kept = KEPT;
    });
    await r.tick();
    await r.stop('enough');
    r.restart();
    await r.tick();

    expect((await r.told()).filter(text => text.includes(KEPT))).toEqual([`What was built so far is kept: ${KEPT}`]);

    const passed = await rebuildRig(fakes => {
      fakes.kept = KEPT;
    });
    await playOut(passed, {});
    expect((await passed.told()).filter(text => text.includes(KEPT))).toEqual([]);
  });

  it('should stop each helper once and name it, and leave the one the owner woke, with the folder it works in', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.seated[0]?.ferret ?? '';
    r.fakes.helpers.set('fy-helps', { parent: builder, state: 'live' });
    r.fakes.helpers.set('fy-woken', { parent: builder, state: 'live' });
    r.fakes.starts.set('fy-woken', { kind: 'known', at: r.fakes.now, by: 'owner' });

    await r.stop('enough');
    await r.tick();
    await r.tick();

    expect(r.fakes.stopped.toSorted()).toEqual([builder, 'fy-helps'].toSorted());
    const told = await r.told();
    const [line, ...more] = told.filter(text => text.includes('its workers started stop too'));
    expect(more).toEqual([]);
    expect(line).toContain('fy-helps');
    // The message is short (a tall one is never sent); the folders stand in the task's note.
    expect(`F12: ${line ?? ''}`.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(told.filter(text => text.includes('fy-helps (/work/fy-helps)'))).toHaveLength(1);
    expect(told.join()).not.toContain('fy-woken');
    expect(r.fakes.closedFolders).toEqual([]);

    const woken = r.fakes.helpers.get('fy-woken');
    if (woken !== undefined) woken.state = 'ended';
    await r.tick();
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should leave the folder to a ferret somebody woke after the end, and take it when that one is done', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'not yet';
    });
    await r.tick();
    await r.stop('enough');
    const [builder] = r.fakes.seated;
    if (builder === undefined) throw new Error('nobody was started');
    builder.state = 'live';
    r.fakes.starts.set(builder.ferret, { kind: 'known', at: r.fakes.now, by: 'owner' });
    r.fakes.closeError = undefined;
    await r.tick();
    expect(r.fakes.closedFolders).toEqual([]);
    expect(builder.state).toBe('live');

    builder.state = 'ended';
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should leave the folder of an earlier loop to whoever works in it, build beside it, and take it when that one is done', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'not yet';
    });
    await r.tick();
    await r.stop('enough');
    const [builder] = r.fakes.seated;
    if (builder === undefined) throw new Error('nobody was started');
    builder.state = 'live';
    r.fakes.starts.set(builder.ferret, { kind: 'known', at: r.fakes.now, by: 'owner' });
    r.fakes.closeError = undefined;
    r.fakes.kept = KEPT;

    await r.start('start-2');
    await r.tick();
    await r.tick();
    expect(r.fakes.closedFolders).toEqual([]);
    expect(r.fakes.live('builder').map(each => each.folder)).toEqual(['/loops/F12-g1', '/loops/F12-g2']);

    builder.state = 'ended';
    r.restart();
    await r.tick();

    expect(await r.run()).toMatchObject({ state: 'active', generation: 2 });
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
    expect((await r.told()).filter(text => text.includes(KEPT))).toEqual([
      `From an earlier loop of this task: What was built so far is kept: ${KEPT}`,
    ]);
  });

  it('should come back for the folder when the ferret that kept it is done after more than a day', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'not yet';
    });
    await r.tick();
    await r.stop('enough');
    const [builder] = r.fakes.seated;
    if (builder === undefined) throw new Error('nobody was started');
    builder.state = 'live';
    r.fakes.starts.set(builder.ferret, { kind: 'known', at: r.fakes.now, by: 'owner' });
    [r.fakes.closeError, r.fakes.kept] = [undefined, KEPT];
    await r.tick();
    r.fakes.advance(25 * 60 * MINUTE);
    await r.tick();
    expect(r.fakes.closedFolders).toEqual([]);

    builder.state = 'ended';
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
    expect((await r.told()).filter(text => text.includes(KEPT))).toHaveLength(1);
  });

  it('should try a folder that can never be saved at every look for a day, and once an hour from then on', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'the disk is full';
    });
    await r.tick();
    await r.stop('enough');
    const looks = async (count: number): Promise<number> => {
      const before = r.fakes.closes;
      for (let look = 0; look < count; look += 1) {
        r.fakes.advance(MINUTE);
        await r.tick();
      }
      return r.fakes.closes - before;
    };
    expect(await looks(5)).toBe(5);

    r.fakes.advance(25 * 60 * MINUTE);
    await r.tick();
    expect(await looks(59)).toBe(0);
    expect(await looks(1)).toBe(1);

    r.fakes.closeError = undefined;
    await looks(60);
    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should say that the folder stays when its files cannot be saved, and take it away when they can', async () => {
    const r = await rebuildRig(fakes => {
      fakes.closeError = 'a lock is held';
    });
    await r.tick();
    await r.stop('enough');
    await r.tick();
    expect((await r.told()).filter(text => text.includes('a lock is held'))).toHaveLength(1);
    expect(r.fakes.closedFolders).toEqual([]);

    r.fakes.closeError = undefined;
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });
});

describe('a daemon that dies', () => {
  const story: Play = {
    review: seat =>
      seat.round === 1 ? { findings: seat.slot === 'review:1:1' ? [PROVED] : [] } : { closes: ['fnd-1'] },
  };
  const setup = (fakes: { task: unknown; red: (commit: string) => boolean; settings: unknown }): void => {
    fakes.task = facts({ size: 'medium' });
    fakes.red = commit => commit === sha(1, 1);
    fakes.settings = { ...DEFAULT_REBUILD, thinkAfter: 1 };
  };

  it('should give the folder of a run back that ended before anybody was started, when the daemon died right after the end', async () => {
    const r = await rebuildRig(fakes => {
      fakes.refusal = { kind: 'waits', why: 'the login has nothing left' };
    });
    await r.tick();
    expect(r.fakes.seated).toEqual([]);
    r.fakes.cutAt = r.fakes.steps + 1;
    await r.stop('enough').catch(() => undefined);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.closedFolders).toEqual([]);

    r.restart();
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should give the folder back when the daemon that died at the end was off for days', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.stubborn.add(r.fakes.live('builder')[0]?.ferret ?? '');
    await r.stop('enough');
    await r.tick();
    expect(r.fakes.live()).toHaveLength(1);
    expect(r.fakes.closedFolders).toEqual([]);
    // It ended by itself meanwhile: nobody looks at the ferrets of a run that ended days ago.
    for (const seat of r.fakes.live()) seat.state = 'ended';
    r.fakes.advance(3 * 24 * 60 * MINUTE);

    r.restart();
    await r.tick();

    expect(r.fakes.closedFolders).toEqual(['F12-g1']);
  });

  it('should end the same after a cut behind every single write and every single effect', async () => {
    const whole = await rebuildRig(setup as never);
    await playOut(whole, story);
    expect((await whole.run())?.state).toBe('passed');
    const { steps } = whole.fakes;
    const seats = seatsOf(whole).toSorted();
    expect(steps).toBeGreaterThan(40);

    for (let cutAt = 1; cutAt <= steps; cutAt += 1) {
      const r = await rebuildRig(fakes => {
        setup(fakes as never);
        fakes.cutAt = cutAt + 1;
      });
      await playOut(r, story);
      // A cut at the very end leaves the clearing up to the next daemon.
      r.restart();
      await r.tick();
      const at = `cut after step ${String(cutAt + 1)} of ${String(steps)}`;
      expect({ at, state: (await r.run())?.state }).toEqual({ at, state: 'passed' });
      expect({ at, seats: seatsOf(r).toSorted() }).toEqual({ at, seats });
      expect({ at, live: r.fakes.live().length, closed: r.fakes.closedFolders.length > 0 }).toEqual({
        at,
        live: 0,
        closed: true,
      });
      expect({ at, passes: (await r.told()).filter(text => text.startsWith('pass ')).length }).toEqual({
        at,
        passes: 1,
      });
    }
  });
});
