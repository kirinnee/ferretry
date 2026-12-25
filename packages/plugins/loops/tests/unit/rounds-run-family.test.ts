/**
 * EVERY END OF A LOOP STOPS ITS HELPERS TOO (`run-family.ts`), through the real runner, ledger and stores: the four ends, a new run
 * of the same task, a stop that fails or hangs, a daemon that was off, and everybody who must be left alone. Invented names only.
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_A } from '../support/rounds-facts.ts';
import { endedLeads } from '../../daemon/lib/rounds/ended-leads.ts';
import { type LastStart, RunFamily } from '../../daemon/lib/rounds/run-family.ts';
import { CONFIG, review, rig, toReviewing } from '../support/rounds-rig.ts';

type Rig = Awaited<ReturnType<typeof rig>>;
const HOUR = 60 * 60_000;

/** A run whose builder is at work and has a helper, which has a helper of its own. */
async function atWork(): Promise<{ r: Rig; builder: string }> {
  const r = await rig();
  await r.ticks(2);
  const builder = r.fakes.ferretOf(1, 'builder');
  helper(r, 'oak', builder);
  helper(r, 'elm', 'oak');
  return { r, builder };
}
function helper(r: Rig, id: string, parent: string, at = r.fakes.now): void {
  r.fakes.standings.set(id, 'live');
  r.fakes.parents.set(id, parent);
  r.fakes.starts.set(id, { kind: 'known', at, by: { ferret: parent } });
}
const stop = async (r: Rig) => await r.runner.stopRun((await r.run()) as never, 'enough');
const restart = async (r: Rig, lead = 'fy-lead') =>
  expect(
    await r.runs.start(lead, `again-${lead}`, {
      task: 'F12',
      project: 'unfiled',
      lead,
      config: CONFIG,
      at: r.fakes.now,
    }),
  ).toBe(true);
const lines = (r: Rig) => r.fakes.sent.filter(each => each.sendId.endsWith(':helpers'));

/** The four ends of a run, each as the runner itself writes it, with a helper of the builder still at work. */
const ENDS: Readonly<Record<string, (r: Rig) => Promise<void>>> = {
  passed: async r => {
    await review(r, r.fakes.ferretOf(1, 'reviewer-0'), 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] } as never;
    await r.ticks(4);
  },
  completed: async r => {
    r.fakes.task = { ...r.fakes.task!, stage: 'built' };
    await r.ticks(1);
  },
  tripped: async r => {
    r.fakes.task = { ...r.fakes.task!, deadlineMs: r.fakes.now - 1 };
    await r.ticks(1);
  },
  stopped: stop,
};

describe('every end takes the family with it', () => {
  for (const [state, end] of Object.entries(ENDS))
    test(`${state}: a helper and the helper of a helper stop, the lead is told once, by name and folder`, async () => {
      const r = await rig();
      await toReviewing(r, HEAD_A);
      helper(r, 'oak', r.fakes.ferretOf(1, 'builder'));
      helper(r, 'elm', 'oak');
      await end(r);
      expect((await r.run())?.state).toBe(state as never);
      await r.ticks(5);
      expect(r.fakes.stopped).toEqual(expect.arrayContaining(['oak', 'elm']));
      expect(r.fakes.stopped.filter(each => each === 'oak')).toHaveLength(1);
      expect(lines(r)).toHaveLength(1);
      expect(lines(r)[0]?.ferret).toBe('fy-lead');
      expect(lines(r)[0]?.message).toContain('oak, elm');
      expect(lines(r)[0]?.message).toContain('fy resume <name>');
      expect(r.fakes.notes.filter(each => each.includes('oak (/work/oak), elm (/work/elm)'))).toHaveLength(1);
    });

  test('a lead that has ended itself: the helpers line waits for it, and is no reason for an item to the owner', async () => {
    const { r } = await atWork();
    r.fakes.standings.set('fy-lead', 'ended');
    r.fakes.wakeRefusals = 100;
    await stop(r);
    await r.ticks(5);
    const owed = (await r.ledger.pending()).filter(each => each.recipient === 'fy-lead');
    expect(owed.map(each => [each.kind, each.sent])).toEqual([['helpers', false]]);
    expect(owed[0]!.tries).toBeGreaterThan(0);
    const record = { name: 'Nova', state: 'stopped', stateAt: '1970-01-01T00:00:01.000Z' };
    const ferrets = { get: async () => record as never, rosterComplete: async () => true };
    expect((await endedLeads({ ledger: r.ledger, ferrets })).leads).toEqual([]);
    // Control: anything else that waits for the same lead does bring the item.
    const other = { pending: async () => owed.map(each => ({ ...each, kind: 'pass' })) };
    expect((await endedLeads({ ledger: other, ferrets })).leads).toHaveLength(1);
    // The task has its one note, and the lead reads the line once it runs again.
    expect(r.fakes.notes.filter(each => each.includes('oak (/work/oak)'))).toHaveLength(1);
    r.fakes.wakeRefusals = 0;
    r.fakes.standings.set('fy-lead', 'live');
    await r.ticks(2);
    expect(lines(r)).toHaveLength(1);
  });

  test('a reviewer that still writes when the run passes is stopped too, and is not named as a helper', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await ENDS.passed!(r);
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.stopped).toContain(reviewer);
    expect(lines(r)).toEqual([]);
  });

  test('a role of another kind of loop counts the same: the look reads the stored runs and roles, never the role’s name', async () => {
    const { r } = await atWork();
    // The table lets only today's names in; a later version may let in more.
    r.w.db.exec('PRAGMA ignore_check_constraints = ON');
    r.w.db.exec(
      "INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES ('F12', 1, 'yew', 'of-another-loop', 'fy-lead', 0)",
    );
    r.fakes.standings.set('yew', 'live');
    helper(r, 'fir', 'yew');
    await stop(r);
    expect(r.fakes.stopped).toEqual(expect.arrayContaining(['yew', 'fir']));
  });

  test('while the run goes on nobody is stopped', async () => {
    const { r } = await atWork();
    await r.ticks(5);
    expect(r.fakes.stopped).toEqual([]);
  });

  test('8 seconds after each end a member starts another one: it is stopped too', async () => {
    const { r } = await atWork();
    await stop(r);
    r.fakes.advance(8_000);
    helper(r, 'late', 'oak');
    await r.ticks(1);
    expect(r.fakes.stopped).toContain('late');
  });
});

describe('an end stands whatever a stop does', () => {
  test('a stop that fails: the end is written, the others stop, and it is tried again', async () => {
    const { r } = await atWork();
    let away = true;
    r.fakes.beforeStop = async ferret => {
      if (away && ferret === 'oak') throw new Error('the terminal is away');
    };
    await stop(r);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.stopped).toContain('elm');
    expect(r.fakes.stopped).not.toContain('oak');
    await r.ticks(3);
    expect(r.fakes.warnings.filter(each => each.includes('could not be stopped yet'))).toHaveLength(1);
    away = false;
    await r.ticks(1);
    expect(r.fakes.stopped).toContain('oak');
  });

  test('a stop that hangs holds back neither the end, nor the others, nor the lead’s line, and is not asked twice', async () => {
    const { r } = await atWork();
    let asked = 0;
    r.fakes.beforeStop = async ferret => {
      if (ferret !== 'oak') return;
      asked += 1;
      await new Promise<never>(() => {});
    };
    const late = async (work: Promise<unknown>) => {
      const done = work.then(() => 'done');
      for (let i = 0; i < 200 && r.fakes.timers.size === 0; i += 1)
        await new Promise(resolve => setTimeout(resolve, 0));
      for (let i = 0; i < 200; i += 1) {
        for (const fire of [...r.fakes.timers]) if (i > 100) fire();
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      return await Promise.race([done, new Promise(resolve => setTimeout(() => resolve('held'), 0))]);
    };
    expect(await late(stop(r))).toBe('done');
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.stopped).toContain('elm');
    expect(await late(r.ticks(1))).toBe('done');
    expect(lines(r)).toHaveLength(1);
    expect(asked).toBe(1);
  });

  test('one ended run cannot be read: the others are still looked at, and it is said', async () => {
    const { fakes } = await rig();
    fakes.standings.set('oak', 'live');
    const family = new RunFamily({
      ended: {
        since: async () =>
          ['F1', 'F2'].map(task => ({ task, generation: 1, endedAt: fakes.now, lead: `fy-lead-${task}` })),
        roles: async run => {
          if (run.task === 'F1') throw new Error('its rows are away');
          return [{ ferret: 'oak', lead: 'fy-lead-F2' }];
        },
      },
      active: async () => [],
      family: fakes.family,
      nowMs: () => fakes.now,
      after: () => () => {},
      info: () => {},
      warn: (what, detail) => fakes.warnings.push(`${what} ${JSON.stringify(detail)}`),
    });
    await family.look();
    expect(fakes.stopped).toEqual(['oak']);
    expect(fakes.warnings.filter(each => each.includes('an ended loop could not be looked at'))).toHaveLength(1);
  });

  test('the family cannot be read: the end is written all the same, and the next look stops it', async () => {
    const { r } = await atWork();
    const living = r.fakes.family.living;
    r.fakes.family.living = async () => {
      throw new Error('the records are loading');
    };
    await stop(r);
    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.stopped).toEqual([]);
    r.fakes.family.living = living;
    await r.ticks(1);
    expect(r.fakes.stopped).toEqual(expect.arrayContaining(['oak', 'elm']));
  });

  test('a run that starts right after: the family of the one before still stops, its own does not', async () => {
    const { r, builder } = await atWork();
    r.fakes.beforeStop = async () => {
      throw new Error('the terminal is away');
    };
    await stop(r);
    r.fakes.advance(1_000);
    await restart(r);
    r.fakes.beforeStop = async () => {};
    r.fakes.advance(15_000);
    await r.ticks(3);
    const second = r.fakes.ferretOf(2, 'builder');
    helper(r, 'ash', second);
    await r.ticks(3);
    expect([...r.fakes.stopped].sort()).toEqual([builder, 'elm', 'oak'].sort());
    expect((await r.run())?.state).toBe('active');
  });

  test.each([2, 23])('the daemon was off for %i hours: a new one stops them, the lead is told once', async hours => {
    const { r } = await atWork();
    r.fakes.beforeStop = async () => {
      throw new Error('the daemon is going down');
    };
    await stop(r);
    r.fakes.beforeStop = async () => {};
    r.fakes.advance(hours * HOUR);
    await r.ticks(2, r.build());
    expect(r.fakes.stopped).toEqual(expect.arrayContaining(['oak', 'elm']));
    expect(lines(r)).toHaveLength(1);
  });
});

describe('the actor decides who was started again', () => {
  const again = async (by: Extract<LastStart, { kind: 'known' }>['by']) => {
    const { r } = await atWork();
    await stop(r);
    r.fakes.stopped.length = 0;
    r.fakes.advance(60_000);
    r.fakes.standings.set('oak', 'live');
    r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by });
    await r.ticks(3);
    return r.fakes.stopped.includes('oak');
  };
  test('a new one a plugin started for a member: stopped too', async () => expect(await again('machine')).toBe(true));
  test('the Board resumed it: it stays', async () => expect(await again('plugin')).toBe(false));
  test('only recoveries after the end can be seen: left alone, said once', async () => {
    const { r } = await atWork();
    await stop(r);
    r.fakes.stopped.length = 0;
    r.fakes.advance(60_000);
    r.fakes.standings.set('oak', 'live');
    r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by: 'recovered' });
    await r.ticks(3);
    expect(r.fakes.stopped).toEqual([]);
    expect(r.fakes.warnings.filter(each => each.includes('only recoveries after the end'))).toHaveLength(1);
  });
  test('only recoveries can be seen, the oldest during the run: stopped', async () => {
    const { r } = await atWork();
    r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by: 'recovered' });
    r.fakes.advance(1_000);
    await stop(r);
    expect(r.fakes.stopped).toContain('oak');
  });

  test('ten minutes later the lead resumes the builder, and the builder starts a helper: both stay for the whole day', async () => {
    const { r, builder } = await atWork();
    await stop(r);
    r.fakes.stopped.length = 0;
    r.fakes.advance(10 * 60_000);
    r.fakes.standings.set(builder, 'live');
    r.fakes.starts.set(builder, { kind: 'known', at: r.fakes.now, by: { ferret: 'fy-lead' } });
    r.fakes.advance(60_000);
    helper(r, 'fir', builder);
    helper(r, 'yew', 'fir');
    await r.ticks(25);
    r.fakes.advance(12 * HOUR);
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual([]);
  });

  test('two members that started each other after the end: stopped, and the look comes back', async () => {
    const { r } = await atWork();
    await stop(r);
    r.fakes.stopped.length = 0;
    r.fakes.advance(1_000);
    for (const [id, by] of [
      ['oak', 'elm'],
      ['elm', 'oak'],
    ] as const) {
      r.fakes.standings.set(id, 'live');
      r.fakes.starts.set(id, { kind: 'known', at: r.fakes.now, by: { ferret: by } });
    }
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual(expect.arrayContaining(['oak', 'elm']));
  });

  test('whom a look stopped is one log line with the names, and nothing is said when nobody was', async () => {
    const { r } = await atWork();
    await stop(r);
    await r.ticks(4);
    const said = r.fakes.said.filter(each => each.includes('were stopped'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('oak, elm');
  });

  test('another member of the family: stopped again', async () => expect(await again({ ferret: 'elm' })).toBe(true));
  test('the lead: it stays', async () => expect(await again({ ferret: 'fy-lead' })).toBe(false));
  test('the owner: it stays', async () => expect(await again('owner')).toBe(false));

  test('the lead started it again while its stop was on the way: the stop is called off', async () => {
    const { r } = await atWork();
    r.fakes.beforeStop = async ferret => {
      if (ferret !== 'oak') return;
      r.fakes.advance(1);
      r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by: { ferret: 'fy-lead' } });
    };
    await stop(r);
    await r.ticks(2);
    expect(r.fakes.stopped).toContain('elm');
    expect(r.fakes.stopped).not.toContain('oak');
  });

  test('the lead resumed it DURING the run: it goes with the run', async () => {
    const { r } = await atWork();
    r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by: { ferret: 'fy-lead' } });
    r.fakes.advance(1_000);
    await stop(r);
    expect(r.fakes.stopped).toContain('oak');
  });
});

describe('who is never stopped', () => {
  test('a ferret the owner started under a role, or woke during the run', async () => {
    const { r, builder } = await atWork();
    helper(r, 'mine', builder);
    r.fakes.persons.add('mine');
    r.fakes.starts.set('oak', { kind: 'known', at: r.fakes.now, by: 'owner' });
    await stop(r);
    await r.ticks(3);
    expect(r.fakes.stopped).toContain('elm');
    expect(r.fakes.stopped).not.toContain('mine');
    expect(r.fakes.stopped).not.toContain('oak');
    expect(lines(r)[0]?.message).not.toContain('mine');
  });

  test('the lead, and what the lead started itself', async () => {
    const { r } = await atWork();
    r.fakes.standings.set('fy-lead', 'live');
    r.fakes.parents.set(r.fakes.ferretOf(1, 'builder'), 'fy-lead');
    helper(r, 'pine', 'fy-lead');
    await stop(r);
    await r.ticks(3);
    expect(r.fakes.stopped).toContain('oak');
    expect(r.fakes.stopped).not.toContain('fy-lead');
    expect(r.fakes.stopped).not.toContain('pine');
  });

  test('a member that leads the next run, and everybody in that run, also after it ended', async () => {
    const { r } = await atWork();
    r.fakes.beforeStop = async () => {
      throw new Error('not yet');
    };
    await stop(r);
    r.fakes.beforeStop = async () => {};
    r.fakes.advance(1_000);
    r.fakes.leads.add('oak');
    await restart(r, 'oak');
    await r.ticks(3);
    const second = r.fakes.ferretOf(2, 'builder');
    r.fakes.parents.set(second, 'oak');
    helper(r, 'ash', second);
    await r.ticks(3);
    expect(r.fakes.stopped).not.toContain('oak');
    expect(r.fakes.stopped).not.toContain(second);
    expect(r.fakes.stopped).not.toContain('ash');
    r.fakes.advance(1_000);
    await stop(r);
    await r.ticks(3);
    expect(r.fakes.stopped).toEqual(expect.arrayContaining([second, 'ash']));
    expect(r.fakes.stopped).not.toContain('oak');
  });

  test('a helper whose causes cannot be read: that one alone, said once', async () => {
    const { r } = await atWork();
    r.fakes.starts.set('oak', { kind: 'unknown', why: 'damaged' });
    await stop(r);
    await r.ticks(4);
    expect(r.fakes.stopped).toContain('elm');
    expect(r.fakes.stopped).not.toContain('oak');
    expect(r.fakes.warnings.filter(each => each.includes('left running'))).toHaveLength(1);
  });

  test('a ROLE whose causes cannot be read is stopped at the end, as before, and left alone when it lives later', async () => {
    const { r, builder } = await atWork();
    r.fakes.starts.set(builder, { kind: 'unknown', why: 'absent' });
    await stop(r);
    expect(r.fakes.stopped).toContain(builder);
    r.fakes.stopped.length = 0;
    r.fakes.standings.set(builder, 'live');
    r.fakes.advance(5 * 60_000);
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual([]);
  });

  test('a run that ended more than a day ago is not looked at', async () => {
    const { r } = await atWork();
    r.fakes.beforeStop = async () => {
      throw new Error('not yet');
    };
    await stop(r);
    r.fakes.beforeStop = async () => {};
    r.fakes.advance(25 * HOUR);
    await r.ticks(2);
    expect(r.fakes.stopped).toEqual([]);
  });
});
