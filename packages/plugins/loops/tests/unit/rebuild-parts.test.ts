import { describe, expect, it } from 'bun:test';
import type { RootHandle } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { LoopNowSchema, type ResultRepairTaker } from '@ferretry/plugin-board/contract';
import { err, ok } from '@ferretry/std';
import { EMPTY_BOOK, REBUILD_BOOKS } from '../../contract/index.ts';
import { BookStore } from '../../daemon/lib/rebuild/book-store.ts';
import { checksIn } from '../../daemon/lib/rebuild/checks.ts';
import { loopFerrets } from '../../daemon/lib/rebuild/ferrets.ts';
import { leadFolder } from '../../daemon/lib/rebuild/lead-folder.ts';
import { needView, openNeeds, settledNeeds, unsettled, designOf } from '../../daemon/lib/rebuild/needs.ts';
import { goalsShown, planOf, shownOnlyOnGitHub } from '../../daemon/lib/rebuild/plan.ts';
import { missingRuntimes } from '../../daemon/lib/rebuild/runtimes-here.ts';
import { passWords, RebuildStart } from '../../daemon/lib/rebuild/start.ts';
import { stopWords } from '../../daemon/lib/rebuild/stop-words.ts';
import { forLead } from '../../daemon/lib/rounds/lead-words.ts';
import { CONFIG } from '../support/rounds-rig.ts';
import { act, playOut, PROVED, REBUILD_CONFIG, rebuildRig, sha } from '../support/rebuild-rig.ts';
import { world } from '../support/world.ts';
import { facts, HEAD_A, SPEC } from '../support/rounds-facts.ts';

const REQUEST = { folder: '/work/lead', runtimes: REBUILD_CONFIG.runtimes };
const LEAD = { kind: 'ferret', ferret: 'fy-lead' } as const;

const refusal = async (work: Promise<unknown>): Promise<ApiError> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error instanceof ApiError) return error;
  throw new Error(`expected a refusal, got ${String(error)}`);
};

const starting = async (setup?: Parameters<typeof rebuildRig>[0]) => {
  const r = await rebuildRig(setup);
  r.w.db.exec('DELETE FROM round_runs');
  const kicks: string[] = [];
  const start = new RebuildStart({
    runs: r.runs,
    board: r.fakes.board,
    ferrets: r.fakes.loopFerrets,
    limits: r.fakes.limits,
    commands: { reaches: (_lead, folder) => folder.startsWith('/work/lead') },
    nowMs: () => r.fakes.now,
    kick: () => kicks.push('kick'),
  });
  return { r, start, kicks };
};

describe('putting a task on the rebuild loop', () => {
  it('should mark the run as this loop’s and look at it at once', async () => {
    const { start, kicks } = await starting();

    const row = await start.start(LEAD, 'a', '&F12', REQUEST);

    expect(row).toMatchObject({ state: 'active', lead: 'fy-lead', config: { loop: 'rebuild' } });
    expect(kicks).toEqual(['kick']);
  });

  it('should take a plan with a check only GitHub runs, and one named reviewer', async () => {
    const { start } = await starting();

    const row = await start.start(LEAD, 'a', 'F12', {
      folder: '/work/lead',
      runtimes: { builder: 'b', reviewers: ['one'] },
    });

    expect(row.state).toBe('active');
  });

  it.each([
    ['tiny', 'then fy task spec --template tiny, fill it in, then fy task spec F12 --file <path>'],
    ['medium', 'then fy task spec --template make, fill it in, then fy task spec F12 --file <path>'],
  ] as const)('should start no %s task without a plan, and name the one step before it', async (size, step) => {
    const { start } = await starting(fakes => {
      fakes.task = facts({ size, specMarkdown: undefined, specDigest: undefined, specApproved: false });
    });

    const refused = await start.start(LEAD, 'a', 'F12', REQUEST).catch((error: unknown) => error);

    expect(refused).toMatchObject({ status: 422 });
    expect(String((refused as Error).message)).toContain('fy task stage F12 spec --reason "<why>"');
    expect(String((refused as Error).message)).toContain(step);
  });

  it.each<[string, Parameters<typeof rebuildRig>[0], number, string]>([
    [
      'a task of another kind',
      f => {
        f.task = facts({ kind: 'act' });
      },
      422,
      'a loop builds make tasks',
    ],
    [
      'a task that is not in work',
      f => {
        f.task = facts({ stage: 'spec' });
      },
      422,
      'work stage',
    ],
    [
      'a plan without a yes',
      f => {
        f.task = facts({ specApproved: false });
      },
      422,
      'no yes',
    ],
    [
      'a task with no plan',
      f => {
        f.task = facts({ specMarkdown: undefined, specDigest: undefined });
      },
      422,
      'no plan',
    ],
    [
      'a plan that cannot be read',
      f => {
        f.task = facts({ specMarkdown: '# nothing' });
      },
      422,
      'Done when',
    ],
    [
      'a task that is not there',
      f => {
        f.task = undefined;
      },
      404,
      'no task',
    ],
    ['a runtime nobody made', f => void f.noRuntime.add('codex-review'), 422, 'there is no runtime codex-review'],
    [
      'the brake',
      f => {
        f.gateRefusal = 'all loops are halted';
      },
      409,
      'all loops are halted',
    ],
    ['a lead that is gone', f => void f.leads.clear(), 422, 'does not exist'],
    [
      'a task somebody else holds',
      f => {
        f.task = facts({ holder: undefined });
      },
      403,
      'held by nobody',
    ],
    [
      'ferrets that are still loading',
      f => {
        f.leads.clear();
        f.rosterComplete = false;
      },
      503,
      'still loading',
    ],
  ])('should refuse %s in a sentence', async (_name, setup, status, words) => {
    const { start, kicks } = await starting(setup);

    const refused = await refusal(start.start(LEAD, 'a', 'F12', REQUEST));

    expect(refused.status).toBe(status);
    expect(refused.message).toContain(words);
    expect(kicks).toEqual([]);
  });

  it('should refuse a folder outside the lead’s, a wrong id, another lead and an owner who names none', async () => {
    const { r, start } = await starting();

    expect((await refusal(start.start(LEAD, 'a', 'F12', { ...REQUEST, folder: '/etc' }))).message).toContain('/etc');
    expect((await refusal(start.start(LEAD, 'b', 'nothing', REQUEST))).status).toBe(400);
    expect((await refusal(start.start(LEAD, 'c', 'F12', { ...REQUEST, lead: 'fy-other' }))).status).toBe(403);
    expect((await refusal(start.start({ kind: 'owner' }, 'd', 'F12', REQUEST))).message).toContain('--lead');
    r.fakes.board.facts = async () => await Promise.reject(new Error('off'));
    expect((await refusal(start.start(LEAD, 'e', 'F12', REQUEST))).status).toBe(503);
  });

  it('should answer the run that goes on already, and refuse it to another lead and to a used request id', async () => {
    const { r, start } = await starting();
    r.fakes.leads.add('fy-second');
    await start.start(LEAD, 'a', 'F12', REQUEST);

    expect((await start.start(LEAD, 'b', 'F12', REQUEST)).generation).toBe(1);
    expect(
      (await refusal(start.start({ kind: 'owner' }, 'c', 'F12', { ...REQUEST, lead: 'fy-second' }))).message,
    ).toContain('fy-lead');
    expect(
      (await refusal(start.start(LEAD, 'a', 'F12', { ...REQUEST, runtimes: { builder: 'x', reviewers: ['y'] } })))
        .status,
    ).toBe(409);
  });
});

describe('the words of a pass', () => {
  const passed = async (setup?: Parameters<typeof rebuildRig>[0]) => {
    const r = await rebuildRig(setup);
    await playOut(r, {});
    const words = passWords({
      runs: r.runs,
      books: r.books,
      board: r.fakes.board,
      tries: r.fakes.tries,
    });
    return { r, words };
  };
  const ENTRY = { task: 'F12', generation: 1, round: 1 };

  it('should name the one commit, its branch, one push and what GitHub still has to show', async () => {
    const { words } = await passed();

    const said = await words(ENTRY, sha(1, 1), { moved: true });

    expect(said).toContain(sha(1, 1).slice(0, 12));
    expect(said).toContain('loop/F12');
    expect(said).toContain('push ONCE');
    expect(said).toContain('Must be green on GitHub after the push: lint. Only they can show G2');
    expect(said).toContain('The task is built');
  });

  it('should fit the plain case with three checks on GitHub whole into what is sent', async () => {
    const { r } = await passed();
    const three = SPEC.replace(
      '- check: lint (proves G2)',
      [
        '- run: tidy (proves G2)',
        ...['publish', 'lint', 'build-linux'].map(name => `- check: ${name} (proves G2)`),
      ].join('\n'),
    );
    const facts = async (task: string) => {
      const read = await r.fakes.board.facts(task);
      return read === undefined ? undefined : { ...read, specMarkdown: three };
    };
    const words = passWords({
      runs: r.runs,
      books: r.books,
      board: { facts },
      tries: r.fakes.tries,
    });

    const said = (await words(ENTRY, sha(1, 1), { moved: true })) ?? '';

    expect(said).toContain('publish, lint, build-linux.');
    expect(forLead('F12', said)).toBe(`F12: ${said}`);
  });

  it('should say what the lead must do in the part of it that is sent, whatever else there is to say', async () => {
    const { r, words } = await passed();
    const typed = async (moved: Parameters<typeof words>[2]) =>
      forLead('F12', (await words(ENTRY, sha(1, 1), moved)) ?? '');

    const said = await typed({ moved: true });
    for (const needed of [
      'git merge --ff-only loop/F12',
      `git cherry-pick ${sha(1, 1).slice(0, 12)}`,
      'The task is built',
      'push ONCE',
      'on GitHub after the push: lint',
    ])
      expect(said).toContain(needed);

    r.fakes.landError = 'a long error of git '.repeat(20);
    const kept = await typed({ moved: false, reason: 'a wait is open' });
    for (const needed of [
      `git cherry-pick ${sha(1, 1).slice(0, 12)}`,
      'NOT built (a wait is open): move it yourself',
      'push ONCE',
    ])
      expect(kept).toContain(needed);
  });

  it('should name where the commit is kept when it could not be put on its branch', async () => {
    const { r, words } = await passed();
    r.fakes.landError = 'loop/F12 holds other work';

    const said = await words(ENTRY, sha(1, 1), { moved: false, reason: 'a wait is open' });

    expect(said).toContain('loop/F12 holds other work');
    expect(said).toContain(`refs/ferretry/loops/F12/g1/commit/${sha(1, 1)}`);
    expect(said).toContain('NOT built (a wait is open)');
  });

  it('should name the ref, not the branch, when the branch has gone on past the commit', async () => {
    const { r, words } = await passed();
    r.fakes.landedElsewhere = 'refs/kept/here';

    const said = await words(ENTRY, sha(1, 1), { moved: true });

    expect(said).toContain('has gone on past it');
    expect(said).toContain('refs/kept/here');
    expect(said).not.toContain('--ff-only');
  });

  it('should say that nothing was run when only GitHub runs a check', async () => {
    const onGitHub = SPEC.replace('- run: bun test packages/x (proves G1)', '- check: unit (proves G1)');
    const without = await passed(fakes => {
      fakes.task = facts({ specMarkdown: onGitHub });
    });
    expect(await without.words(ENTRY, sha(1, 1), { moved: true })).toContain('No check was run');

    const { words } = await passed();
    expect(await words(ENTRY, sha(1, 1), { moved: true })).not.toContain('No check was run');
  });

  it('should name no GitHub check when every check ran here, and no goal when a run here shows each one as well', async () => {
    const allHere = SPEC.replace('- check: lint (proves G2)', '- run: bun lint (proves G2)');
    const here = await passed(fakes => {
      fakes.task = facts({ specMarkdown: allHere });
    });
    expect(await here.words(ENTRY, sha(1, 1), { moved: true })).not.toContain('on GitHub');

    const both = SPEC.replace('- check: lint (proves G2)', '- run: bun lint (proves G2)\n- check: lint (proves G2)');
    const twice = await passed(fakes => {
      fakes.task = facts({ specMarkdown: both });
    });
    const said = (await twice.words(ENTRY, sha(1, 1), { moved: true })) ?? '';
    expect(said).toContain('Must be green on GitHub after the push: lint.');
    expect(said).not.toContain('Only they can show');
  });

  it('should say nothing about a pass of the loop before this one', async () => {
    const { words } = await passed();

    expect(await words(ENTRY, HEAD_A, { moved: true })).toBeUndefined();
  });
});

describe('a run of the loop that is gone', () => {
  it('should end once: stopped, its ferrets too, its lead told, over a restart, with nobody started, and the Board shows it', async () => {
    const r = await rebuildRig(undefined, CONFIG);
    const round = facts().specDigest ?? '';
    const run = await r.run();
    if (run === undefined) throw new Error('no run');
    await r.ledger.open(run, 1, r.fakes.now, round);
    r.fakes.helpers.set('fy-old-builder', { parent: 'fy-lead', state: 'live' });
    await r.rounds.addRole('old', {
      task: 'F12',
      round: 1,
      ferret: 'fy-old-builder',
      role: 'builder',
      lead: 'fy-lead',
      startedAt: r.fakes.now,
    });

    await r.tick();
    r.restart();
    await r.tick();
    await r.tick();

    const ended = await r.run();
    expect(ended).toMatchObject({ state: 'stopped' });
    expect(ended?.reason).toContain('an update took this older kind of loop away');
    expect((await r.told()).filter(words => words.includes('an update took'))).toHaveLength(1);
    expect(r.fakes.seated).toEqual([]);
    expect(r.fakes.stopped).toEqual(['fy-old-builder']);
    const [shown] = await r.now.all();
    expect(LoopNowSchema.parse(shown)).toMatchObject({ loop: 'today', now: { kind: 'ended', how: 'stopped' } });
  });
});

describe('the engine’s ferrets', () => {
  const port = (over: Record<string, unknown> = {}) => {
    const calls: string[] = [];
    const states = new Map<string, Record<string, unknown>>();
    const ferrets = {
      rosterComplete: async () => true,
      get: async (id: string) => states.get(id),
      children: (id: string) => (id === 'a' ? ['b'] : id === 'b' ? ['c'] : []),
      start: async (request: Record<string, unknown>) => {
        calls.push(`start ${String(request.by)} ${String(request.mayWait)}`);
        return ok('a');
      },
      resume: async (id: string, words: string) => {
        calls.push(`resume ${id} ${words}`);
        return ok(id);
      },
      stop: async (id: string) => {
        calls.push(`stop ${id}`);
        if (id !== 'c') states.set(id, { state: 'stopped' });
      },
      ...over,
    };
    const missing = async (names: readonly string[]) => names.filter(name => name === 'gone');
    const today = { standing: async () => 'ended' as const, leadStanding: async () => 'live' as const };
    return {
      calls,
      states,
      loop: loopFerrets(ferrets as never, today, missing),
      withToday: (standing: 'ended' | 'live') =>
        loopFerrets(ferrets as never, { ...today, standing: async () => standing }, missing),
    };
  };
  const REQ = { requestId: 'x', lead: 'l', folder: '/f', runtime: 'r', title: 't', prompt: 'p' };

  it('should start as the loop, with leave to stand in the start line', async () => {
    const { calls, loop } = port();

    expect(await loop.start(REQ)).toEqual(ok({ ferret: 'a' }));
    expect(calls).toEqual(['start loop true']);
  });

  it.each([
    ['no login just now', { code: 'login_unavailable', reason: 'used up' }, 'waits'],
    ['a full machine', { code: 'runner_unavailable', reason: 'memory is low' }, 'waits'],
    ['the start rules', { code: 'refused', reason: 'not now' }, 'waits'],
    ['a folder nobody may use', { code: 'folder', reason: 'outside' }, 'error'],
    ['a request used for something else', { code: 'digest-mismatch' }, 'error'],
    ['a start that failed once', { code: 'failed', reason: 'pane' }, 'error'],
    ['a ferret that never ran', { code: 'failed', reason: 'pane', over: true }, 'over'],
  ])('should tell %s apart', async (_name, error, kind) => {
    const { loop } = port({ start: async () => err(error) });

    expect(await loop.start(REQ)).toMatchObject({ ok: false, error: { kind } });
  });

  describe('a ferret that ended', () => {
    const STAMP = '2026-12-25T12:00:00.000Z';
    const stopped = (cause?: Record<string, unknown>) => ({
      state: 'stopped',
      stateAt: STAMP,
      ...(cause === undefined ? {} : { cause }),
    });
    const line = (act: string, actor: Record<string, unknown>) => ({ at: STAMP, act, actor, bootId: 'b' });
    const reading = async (summary: Record<string, unknown>, read: unknown) => {
      const { states, loop } = port({ causes: async () => read });
      states.set('x', summary);
      return await loop.look('x');
    };

    it('should be finished when its own done ended it, or no cause is on record', async () => {
      expect(await reading(stopped({ kind: 'completed' }), { kind: 'unavailable' })).toEqual({ standing: 'ended' });
    });

    it('should not be finished when no cause is on record, and not when it is gone', async () => {
      expect(await reading(stopped(), { kind: 'unavailable' })).toEqual({
        standing: 'ended',
        stop: { by: 'unread', why: 'it ended and no cause is on record', atMs: Date.parse(STAMP) },
      });
      const { loop } = port();
      expect(await loop.look('nobody')).toEqual({
        standing: 'gone',
        stop: { by: 'other', why: 'its record is gone', atMs: 0 },
      });
    });

    it('should look past the loop’s own stops', async () => {
      const look = await reading(stopped({ kind: 'stopped' }), {
        kind: 'read',
        causes: [
          line('start', { kind: 'owner' }),
          line('stop', { kind: 'plugin', id: 'usage' }),
          line('stop', { kind: 'plugin', id: 'loops' }),
        ],
      });

      expect(look).toMatchObject({ stop: { by: 'limit' } });
    });

    const STOPS: readonly (readonly [string, Record<string, unknown>, 'limit' | 'other', string])[] = [
      [
        'the usage plugin stopped it',
        { kind: 'plugin', id: 'usage' },
        'limit',
        'its login ran out of what it may spend',
      ],
      ['the owner stopped it', { kind: 'owner' }, 'other', 'the owner stopped it'],
      ['the Warden stopped it', { kind: 'warden' }, 'other', 'the Warden stopped it'],
      ['its lead stopped it', { kind: 'ferret', id: 'lead' }, 'other', 'its lead stopped it'],
    ];
    it.each(STOPS)('should say who stopped it: %s', async (_name, actor, by, why) => {
      const look = await reading(stopped({ kind: 'stopped' }), {
        kind: 'read',
        causes: [line('start', { kind: 'owner' }), line('stop', actor)],
      });

      // Only the owner's own press is marked: a person has to hear that the loop goes on.
      const byOwner = actor.kind === 'owner' ? { byOwner: true as const } : {};
      expect(look).toEqual({ standing: 'ended', stop: { by, why, atMs: Date.parse(STAMP), ...byOwner } });
    });

    it('should name another plugin that stopped it, and a crash by itself, whoever stopped it before', async () => {
      const ended = async (actor: Record<string, unknown>, cause: Record<string, unknown> = { kind: 'stopped' }) =>
        await reading(stopped(cause), {
          kind: 'read',
          causes: [line('start', { kind: 'owner' }), line('stop', actor)],
        });

      expect(await ended({ kind: 'plugin', id: 'board' })).toEqual({
        standing: 'ended',
        stop: { by: 'other', why: 'the board plugin stopped it', atMs: Date.parse(STAMP) },
      });
      expect(await ended({ kind: 'daemon' })).toEqual({
        standing: 'ended',
        stop: { by: 'other', why: 'it ended before it said it was done (stopped)', atMs: Date.parse(STAMP) },
      });
      expect(await ended({ kind: 'plugin', id: 'board' }, { kind: 'agent_crashed', exitCode: 1 })).toEqual({
        standing: 'ended',
        stop: { by: 'other', why: 'the agent exited with code 1', atMs: Date.parse(STAMP) },
      });
    });

    it('should be on its way back when it stopped and the newest line is no stop, as with Restart CLI', async () => {
      const look = await reading(stopped({ kind: 'stopped' }), {
        kind: 'read',
        causes: [line('start', { kind: 'owner' }), line('revive', { kind: 'owner' })],
      });

      expect(look).toMatchObject({ standing: 'ended', stop: { by: 'unread' } });
    });

    it('should say it gave up itself when the stop is its own', async () => {
      const look = await reading(stopped({ kind: 'stopped' }), {
        kind: 'read',
        causes: [line('start', { kind: 'owner' }), line('stop', { kind: 'ferret', id: 'x' })],
      });

      expect(look).toMatchObject({ stop: { by: 'other', why: 'it gave up and said so: read what it said last' } });
    });

    it('should read a dead program as another end whatever stopped it before', async () => {
      const look = await reading(stopped({ kind: 'terminal_gone' }), {
        kind: 'read',
        causes: [
          line('start', { kind: 'owner' }),
          line('stop', { kind: 'plugin', id: 'usage' }),
          line('revive', { kind: 'plugin', id: 'loops' }),
        ],
      });

      expect(look).toMatchObject({ stop: { by: 'other' } });
    });

    it('should look past the loop’s own wake and its own stop after it', async () => {
      const look = await reading(stopped({ kind: 'stopped' }), {
        kind: 'read',
        causes: [
          line('start', { kind: 'owner' }),
          line('stop', { kind: 'plugin', id: 'usage' }),
          line('revive', { kind: 'ferret', id: 'x' }),
          line('stop', { kind: 'plugin', id: 'loops' }),
        ],
      });

      expect(look).toMatchObject({ stop: { by: 'limit' } });
    });

    it('should know when it was last started or brought back', async () => {
      const later = '2026-12-25T15:00:00.000Z';
      const { loop } = port({
        causes: async () => ({
          kind: 'read',
          causes: [
            line('start', { kind: 'owner' }),
            line('stop', { kind: 'plugin', id: 'usage' }),
            { ...line('revive', { kind: 'owner' }), at: later },
          ],
        }),
      });

      expect(await loop.lastStart('x')).toBe(Date.parse(later));
      expect(await port({ causes: async () => ({ kind: 'unavailable' }) }).loop.lastStart('x')).toBeUndefined();
    });

    it('should say what ended it when no stop is on record', async () => {
      const look = await reading(stopped({ kind: 'agent_crashed', exitCode: 1 }), {
        kind: 'read',
        causes: [line('start', { kind: 'owner' })],
      });

      expect(look).toEqual({
        standing: 'ended',
        stop: { by: 'other', why: 'the agent exited with code 1', atMs: Date.parse(STAMP) },
      });
    });

    it.each([[{ kind: 'unavailable' }], [{ kind: 'absent' }], [{ kind: 'damaged', causes: [], unreadable: 1 }]])(
      'should say it cannot be read when the cause record cannot (%j)',
      async read => {
        expect(await reading(stopped({ kind: 'stopped' }), read)).toMatchObject({
          standing: 'ended',
          stop: { by: 'unread' },
        });
      },
    );
  });

  it('should not wait for a runtime that was taken away', async () => {
    const { loop } = port({ start: async () => err({ code: 'refused', reason: 'no such runtime' }) });

    expect(await loop.start({ ...REQ, runtime: 'gone' })).toMatchObject({ ok: false, error: { kind: 'error' } });
  });

  it('should see who waits in the line, who ended, who is gone and who is only not loaded yet', async () => {
    const { states, loop, withToday } = port();
    states.set('waits', {
      state: 'starting',
      waiting: { condition: 'waits for memory, 2 ahead of it, starts by itself' },
    });
    states.set('runs', { state: 'working', waiting: { condition: 'its own CI' } });
    states.set('over', { state: 'stopped' });

    expect(await loop.look('waits')).toEqual({ standing: 'live', waitsFor: 'memory, 2 ahead of it' });
    expect(await loop.look('runs')).toEqual({ standing: 'live' });
    expect(await loop.look('over')).toMatchObject({ standing: 'ended' });
    expect(await loop.look('nobody')).toMatchObject({ standing: 'gone' });
    // Stopped by a computer restart and still on its way back: today's one rule says so, and it is asked.
    expect(await withToday('live').look('over')).toEqual({ standing: 'live' });
    const loading = port({ rosterComplete: async () => false });
    expect(await loading.loop.look('nobody')).toEqual({ standing: 'live' });
  });

  it('should stop a ferret first and then everybody below it, and count who still runs', async () => {
    const { calls, states, loop } = port();
    for (const id of ['a', 'b', 'c']) states.set(id, { state: 'working' });

    expect(await loop.stopAll('a', 'over')).toBe(1);
    expect(calls).toEqual(['stop a', 'stop b', 'stop c']);
    expect(await loop.living('a')).toBe(1);
  });

  it('should go on with the helpers when a ferret’s terminal cannot be killed, and count it as running', async () => {
    const asked: string[] = [];
    const { states, loop } = port({
      stop: async (id: string) => {
        asked.push(id);
        if (id === 'a') throw new Error('the terminal could not be killed');
        states.set(id, { state: 'stopped' });
      },
    });
    for (const id of ['a', 'b', 'c']) states.set(id, { state: 'working' });

    expect(await loop.stopAll('a', 'over')).toBe(1);
    expect(asked).toEqual(['a', 'b', 'c']);
  });

  it('should wake a ferret with the words, or say why it cannot', async () => {
    const { calls, loop } = port();
    expect(await loop.wake('a', 'go on')).toEqual(ok(undefined));
    expect(calls).toEqual(['resume a go on']);
    expect(await port({ resume: async () => err({ code: 'refused', reason: 'cut off' }) }).loop.wake('a', 'x')).toEqual(
      err('cut off'),
    );
    expect(await loop.leadStanding('l')).toBe('live');
  });
});

describe('which runtimes exist', () => {
  const api = {
    resolve: async (id: string) =>
      id === 'here' ? { ok: true } : { ok: false, refusal: id === 'off' ? 'disabled' : 'unknown', sentence: 'no' },
    catalog: async () => [{ label: 'My Codex' }],
  };

  it('should name only those nothing on this computer has, by their own or by the owner’s name', async () => {
    const missing = missingRuntimes(() => api as never);

    expect(await missing(['here', 'off', 'My Codex', 'typo', 'typo'])).toEqual(['typo']);
  });

  it('should call nothing missing while nobody can say', async () => {
    expect(await missingRuntimes(() => undefined)(['typo'])).toEqual([]);
    const broken = { ...api, resolve: async () => await Promise.reject(new Error('off')) };
    expect(await missingRuntimes(() => broken as never)(['typo'])).toEqual([]);
  });
});

describe('the place of the checks', () => {
  const place = (held: string[] = [], over: Partial<Record<string, unknown>> = {}) => {
    const git: string[] = [];
    const root = {
      resolve: (name: string) => (name.includes('..') ? err('outside') : ok(name === '' ? '/wt' : `/wt/${name}`)),
      lstat: async (path: string) => (held.includes(path) ? {} : undefined),
      list: async () => ['.gitignore', '.fy-round-check-old'],
      remove: async (path: string) => void held.splice(held.indexOf(path), 1),
      writeText: async (path: string) => void held.push(path),
      ...over,
    } as unknown as RootHandle;
    const checks = checksIn({
      worktrees: () => root,
      clock: {} as never,
      placement: () => undefined,
      spawn: {
        run: async (_git: string, args: readonly string[], { cwd }: { cwd: string }) => {
          git.push(
            `${cwd}: ${args.slice(0, 2).join(' ')} ${args.at(-2) === '--force' ? args.at(-1) : (args[3]?.replace(/-[0-9a-f]{8}$/u, '') ?? '')}`.trim(),
          );
          return { exitCode: 0, signal: null, stdout: '', stderr: '' };
        },
      } as never,
    });
    return { git, held, checks };
  };

  it('should make the clean copy inside the try folder, hidden from git, and take a left one away first', async () => {
    const { git, held, checks } = place(['/wt/loops/F12-g1/.fy-checks']);

    const opened = await checks.open('fy-lead', '/wt/loops/F12-g1', HEAD_A);

    expect(opened.ok).toBe(true);
    expect(checks.reaches('fy-lead', '/anywhere')).toBe(true);
    expect(held).toEqual(['/wt/loops/F12-g1/.fy-checks/.gitignore']);
    expect(git).toEqual([
      '/wt/loops/F12-g1: worktree remove /wt/loops/F12-g1/.fy-checks/.fy-round-check-old',
      `/wt/loops/F12-g1/.fy-checks: worktree add /wt/loops/F12-g1/.fy-checks/.fy-round-check-${HEAD_A.slice(0, 12)}`,
    ]);
  });

  it('should say why it cannot', async () => {
    expect((await place().checks.open('l', '/work/lead', HEAD_A)).ok).toBe(false);
    expect((await place().checks.open('l', '/wt/..', HEAD_A)).ok).toBe(false);
    const full = place([], { writeText: async () => await Promise.reject(new Error('the disk is full')) });
    expect(await full.checks.open('l', '/wt/loops/x', HEAD_A)).toMatchObject({
      ok: false,
      error: expect.stringContaining('the disk is full'),
    });
  });
});

describe('the lead’s own folder', () => {
  const read = (stdout: string, exitCode = 0) =>
    leadFolder({
      work: () => ({ resolve: () => ok('/work/lead') }) as unknown as RootHandle,
      spawn: { run: async () => ({ exitCode, signal: null, stdout, stderr: '' }) } as never,
    });

  it('should count what is in no commit, and nothing when it cannot be read', async () => {
    expect(await read(' M a\n?? b\n').uncommitted('l', '/work/lead')).toBe(2);
    expect(await read('', 128).uncommitted('l', '/work/lead/sub')).toBe(0);
    expect(await read('?? x\n').uncommitted('l', '/etc')).toBe(0);
  });
});

describe('why a run is over', () => {
  const run = { state: 'tripped', reason: 'The round limit is used up.', generation: 2 } as const;
  const said = (generation: number, answer: 'go-on' | 'not-worth-it') => ({
    checkpoints: [{ generation, round: 3, at: 1, by: 'x', answer: { answer, why: 'it costs more than it gives' } }],
  });

  it('should be the checkpointer’s words only when it stopped this very run', () => {
    expect(stopWords(run, said(2, 'not-worth-it'))).toBe('It is not worth going on: it costs more than it gives.');
    expect(stopWords(run, said(2, 'go-on'))).toBe('The round limit is used up.');
    expect(stopWords(run, said(1, 'not-worth-it'))).toBe('The round limit is used up.');
    expect(stopWords({ ...run, state: 'stopped', reason: null }, said(2, 'not-worth-it'))).toBe('the loop is over');
    expect(stopWords({ ...run, state: 'active' }, said(2, 'not-worth-it'))).toBeUndefined();
  });
});

describe('what the Board shows', () => {
  it('should name the round, who works and what is waited for, and go silent for nobody it does not know', async () => {
    const r = await rebuildRig(fakes => {
      fakes.line = 'memory, it is next';
    });
    const heard: string[] = [];
    const off = r.now.subscribe(now => void heard.push(now.now.kind));
    expect((await r.now.all())[0]?.now).toEqual({ kind: 'began' });

    await r.tick();
    const [builder] = r.fakes.seated;
    expect((await r.now.all())[0]).toMatchObject({
      task: 'F12',
      loop: 'rebuild',
      now: { kind: 'working', round: 1, of: 6, role: 'builder', ferrets: [], waitsFor: 'memory, it is next' },
    });
    if (builder !== undefined) builder.waitsFor = undefined;
    r.fakes.line = undefined;
    expect((await r.now.all())[0]?.now).toEqual({
      kind: 'working',
      round: 1,
      of: 6,
      role: 'builder',
      ferrets: [builder?.ferret ?? ''],
    });
    const roles: string[] = [];
    for (let look = 0; look < 12 && (await r.run())?.state === 'active'; look += 1) {
      await act(r, { review: seat => (seat.round === 1 ? { findings: [PROVED] } : { closes: ['fnd-1'] }) });
      const { now } = (await r.now.all())[0] ?? {};
      if (now?.kind === 'working') roles.push(`${String(now.round)} ${now.role}`);
      await r.tick();
    }

    expect(roles).toEqual(['1 checks', '1 reviewer', '1 quick-fix', '2 checks', '2 reviewer']);
    expect((await r.now.all())[0]?.now).toEqual({ kind: 'ended', how: 'passed', words: 'The loop passed.' });
    expect(heard.length).toBeGreaterThan(3);
    off();
    r.fakes.advance(25 * 60 * 60_000);
    expect(await r.now.all()).toEqual([]);
  });

  it('should name a run from its start to a day after its end over a restart, and the others too when its book is damaged', async () => {
    const r = await rebuildRig();
    const other = { task: 'F13', project: 'unfiled', lead: 'fy-lead', config: REBUILD_CONFIG, at: r.fakes.now };
    await r.runs.start('fy-lead', 'start-2', other);
    await r.tick();
    r.restart();
    const named = async () => (await r.now.all()).map(({ task, now }) => `${task} ${now.kind}`).sort();
    expect(await named()).toEqual(['F12 working', 'F13 working']);

    r.folder.plant(REBUILD_BOOKS, '{ not json', 'F12');
    expect(await named()).toEqual(['F12 began', 'F13 working']);
    await r.stop('the lead stopped it');
    r.restart();
    expect(await named()).toEqual(['F12 ended', 'F13 working']);
  });

  it('should say why a seat has no ferret yet, and drop it when one sits there', async () => {
    const r = await rebuildRig(fakes => {
      fakes.refusal = { kind: 'waits', why: 'the login has nothing left' };
    });
    await r.tick();
    expect((await r.now.all())[0]?.now).toMatchObject({
      role: 'builder',
      ferrets: [],
      waitsFor: 'its start (the login has nothing left)',
    });

    r.fakes.refusal = undefined;
    await r.tick();
    const { now } = (await r.now.all())[0] ?? {};
    expect(now).toMatchObject({ role: 'builder', ferrets: [r.fakes.seated[0]?.ferret] });
    expect(now).not.toHaveProperty('waitsFor');
  });

  it('should not show the next loop of a task what the one before it waited for', async () => {
    const r = await rebuildRig(fakes => {
      fakes.refusal = { kind: 'waits', why: 'the login has nothing left' };
    });
    await r.tick();
    const before = await r.run();
    await r.stop('enough');
    await r.start('start-2');
    const run = await r.run();
    if (before === undefined || run === undefined) throw new Error('no run');

    expect(r.whyWaits(before)).toBeUndefined();
    expect(r.whyWaits(run)).toBeUndefined();
  });

  it.each([
    ['stopped', { kind: 'ended', how: 'stopped', words: 'The loop was stopped: enough' }],
    ['completed', { kind: 'ended', how: 'stopped', words: 'The task was moved on by hand, outside the loop.' }],
    ['deadline', { kind: 'ended', how: 'stopped', words: 'The deadline has passed.' }],
  ])('should say how it ended: %s', async (how, now) => {
    const r = await rebuildRig();
    if (how === 'stopped') await r.stop('enough');
    if (how === 'completed') r.fakes.task = facts({ stage: 'done' });
    if (how === 'deadline') r.fakes.task = facts({ deadlineMs: 1 });
    await r.tick();

    const [row] = await r.now.all();
    expect(LoopNowSchema.parse(row).now).toEqual(now as never);
  });
});

describe('the plan', () => {
  it('should keep the checks GitHub runs apart, and name the goals only they show', () => {
    const plan = planOf(facts());
    if (!plan.ok) throw new Error('no plan');

    expect(plan.value.checks.map(each => each.command)).toEqual(['bun test packages/x']);
    expect(plan.value.onGitHub).toEqual([{ name: 'lint', proves: ['G2'] }]);
    expect(shownOnlyOnGitHub(plan.value)).toEqual(['G2']);
    expect(goalsShown(plan.value, new Set())).toEqual([
      { id: 'G1', shown: false },
      { id: 'G2', shown: true },
    ]);
    expect(plan.value.markdown).toBe(SPEC);
  });
});

describe('which need stands', () => {
  const finding = (id: string, issue: string, over: object = {}) => ({ ...PROVED, id, issue, ...over }) as never;
  const place = (id: string, over: object = {}) => ({
    place: 'need',
    finding: id,
    why: 'w',
    mustHold: `hold ${id}`,
    ...over,
  });
  const weighing = (round: number, places: object[], earlier: object[] = []) => ({
    generation: 1,
    round,
    at: 1,
    by: 'd',
    weighing: { sha: HEAD_A, places, earlier, keep: [] },
  });
  const at = (round: number, ...findings: never[]) => ({ generation: 1, round, findings });
  const base = { closed: new Set<string>(), rulings: [] };
  const ids = (needs: readonly { finding: { id: string } }[]): string[] => needs.map(need => need.finding.id);

  it('should give its place to a newer need on the same issue, and keep an older one nobody spoke about', () => {
    const book = {
      ...EMPTY_BOOK,
      weighings: [weighing(1, [place('fnd-1'), place('fnd-2')]), weighing(2, [place('fnd-3')])],
    } as never;
    const rounds = [at(1, finding('fnd-1', 'i1'), finding('fnd-2', 'i2')), at(2, finding('fnd-3', 'i1'))];

    const open = openNeeds({ ...base, book, rounds });

    expect(ids(open)).toEqual(['fnd-3', 'fnd-2']);
    expect(ids(unsettled(open, [finding('fnd-9', 'i2')]))).toEqual(['fnd-3']);
  });

  it('should count a proved finding nobody weighed, and not one that was only read in the code', () => {
    const rounds = [
      at(
        1,
        finding('fnd-1', 'i1'),
        finding('fnd-2', 'i2', { evidence: [{ kind: 'code-reading', detail: 'looks odd' }] }),
      ),
    ];

    expect(ids(openNeeds({ ...base, book: EMPTY_BOOK, rounds }))).toEqual(['fnd-1']);
  });

  it('should not count one its reviewer called small, except about a goal, and never let it take the place of an older need', () => {
    const small = finding('fnd-2', 'i1', { severity: 'low' });
    const goal = finding('fnd-3', 'i3', { severity: 'low', evidence: [{ kind: 'goal', detail: 'G1 is missed' }] });
    const book = { ...EMPTY_BOOK, weighings: [weighing(1, [place('fnd-1')])] } as never;

    expect(ids(openNeeds({ ...base, book, rounds: [at(1, finding('fnd-1', 'i1')), at(2, small, goal)] }))).toEqual([
      'fnd-3',
      'fnd-1',
    ]);
  });

  it('should be over by a verdict, by a later weighing and by a ruling, and stay right afterwards', () => {
    const book = {
      ...EMPTY_BOOK,
      weighings: [
        weighing(1, [place('fnd-1'), place('fnd-2'), place('fnd-3')]),
        weighing(2, [], [{ finding: 'fnd-2', gone: true, how: 'seen' }]),
      ],
    } as never;
    const rounds = [at(1, finding('fnd-1', 'i1'), finding('fnd-2', 'i2'), finding('fnd-3', 'i3')), at(2)];
    const rulings = [{ finding: finding('fnd-3', 'i3'), round: 1, evidenceSeen: [...PROVED.evidence] }] as never;
    const all = { book, rounds, closed: new Set(['fnd-1']), rulings };

    expect(openNeeds(all)).toEqual([]);
    expect(settledNeeds(all)).toEqual(['hold fnd-1', 'hold fnd-2']);
  });

  it('should let a reviewer close a finding that was merged into an open need', () => {
    const book = {
      ...EMPTY_BOOK,
      weighings: [weighing(1, [place('fnd-1'), { place: 'merged', finding: 'fnd-2', into: 'fnd-1' }])],
    } as never;
    const open = openNeeds({ ...base, book, rounds: [at(1, finding('fnd-1', 'i1'), finding('fnd-2', 'i2'))] });

    expect(needView(book, open)).toEqual([
      { id: 'fnd-1', mergedInto: null },
      { id: 'fnd-2', mergedInto: 'fnd-1' },
    ]);
  });

  it('should keep the last new design until another new one', () => {
    const row = (round: number, answer: object) => ({ generation: 1, round, at: 1, by: 'r', answer });
    const page = { answer: 'new', why: 'w', page: 'p' };
    const book = { ...EMPTY_BOOK, redesigns: [row(3, page), row(4, { answer: 'keep', why: 'k' })] } as never;

    expect(designOf(book, [at(3), at(4)])).toEqual(page as never);
    expect(designOf(book, [at(1)])).toBeUndefined();
  });
});

describe('the book', () => {
  it('should keep the first answer, know the same again, and refuse another', async () => {
    const { books } = await rebuildRig();
    const at = { generation: 1, round: 1, at: 5 };
    const answer = (why: string) => ({
      kind: 'checkpoint' as const,
      by: 'fy-c',
      answer: { answer: 'go-on' as const, why },
    });

    expect(await books.record('F12', at, answer('a'))).toBe('first');
    expect(await books.record('F12', { ...at, at: 9 }, answer('a'))).toBe('same');
    expect(await books.record('F12', at, answer('b'))).toBe('other');
    expect((await books.read('F12')).checkpoints).toHaveLength(1);
  });

  it('should make room with rows of earlier runs only', async () => {
    const held = {
      current: {
        ...EMPTY_BOOK,
        tries: Array.from({ length: 200 }, (_, index) => ({
          generation: index === 7 ? 1 : 2,
          round: index + 1,
          at: 1,
          base: HEAD_A,
          sha: null,
          sentBack: 0,
        })),
      },
    };
    const books = new BookStore({
      read: async () => ok(held.current) as never,
      update: async (_file: unknown, next: (book: never) => never) => {
        held.current = next(held.current as never);
        return ok(undefined) as never;
      },
    } as never);

    await books.putTry('F12', { generation: 2, round: 201 }, { base: HEAD_A }, 1);

    expect(held.current.tries).toHaveLength(200);
    expect(held.current.tries.every(each => each.generation === 2)).toBe(true);
    expect(await books.putTry('F12', { generation: 2, round: 300 }, { sha: HEAD_A }, 1).catch(String)).toContain(
      'no try to change',
    );
  });
});

describe('who takes the press', () => {
  it('should be Loops: the daemon half answers the Board’s hook, and a task without a pass has nothing to repair', async () => {
    const w = await world();
    const taken = w.contribution('board.result-repair') as { id: string; item: ResultRepairTaker }[];

    expect(taken.map(each => each.id)).toEqual(['loops']);
    expect((await taken[0]?.item.repair('F12', 5))?.kind).toBe('nothing');
    await w.host.stop();
  });
});
