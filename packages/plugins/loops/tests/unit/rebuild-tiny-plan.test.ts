import { describe, expect, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  RoundRunConfigSchema,
  RoundStartRequestSchema,
  SHORT_PLANS,
  SHORT_PLAN_LETTERS,
  readMakeSpec,
  tinyPlanForm,
  unfilledLines,
} from '../../contract/index.ts';
import { buildRunVerbs } from '../../cli/lib/run-commands.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { factsOf } from '../../daemon/lib/rounds/adapters.ts';
import { OWNER_GO_MOVES, ShortPlans, TINY_MOVES, boardHasPlan, isTiny } from '../../daemon/lib/rebuild/short-plan.ts';
import { RebuildStart, passWords } from '../../daemon/lib/rebuild/start.ts';
import type { RoundBoard } from '../../daemon/lib/rounds/ports.ts';
import { playOut, REBUILD_CONFIG, rebuildRig, sha } from '../support/rebuild-rig.ts';
import { facts, SPEC } from '../support/rounds-facts.ts';

/** Three lines for a tiny task, as a lead fills in the form. */
const THREE_LINES = [
  '## Goal',
  '',
  'Say hello',
  '',
  '## Done when',
  '',
  '- G1: hello is said',
  '',
  '## Built check',
  '',
  '- run: bun test packages/x (proves G1)',
  '',
].join('\n');

const NO_PLAN = {
  size: 'tiny',
  risk: 'low',
  clearTiny: true,
  triaged: true,
  specMarkdown: undefined,
  specDigest: undefined,
  specApproved: false,
} as const;
const REQUEST = { folder: '/work/lead', runtimes: REBUILD_CONFIG.runtimes };
const LEAD = { kind: 'ferret', ferret: 'fy-lead' } as const;

const plansOf = () => {
  const folder = new MemoryStateFolder(() => 1_000);
  const port = folder.port([SHORT_PLANS]);
  return { folder, plans: new ShortPlans(port) };
};

const refusal = async (work: Promise<unknown>): Promise<ApiError> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error instanceof ApiError) return error;
  throw new Error(`expected a refusal, got ${String(error)}`);
};

/** The start over the real rows, a made-up Board and the real short plans. */
const starting = async (setup?: Parameters<typeof rebuildRig>[0]) => {
  const { plans, folder } = plansOf();
  const r = await rebuildRig(fakes => {
    fakes.task = facts(NO_PLAN);
    setup?.(fakes);
    fakes.board = plans.over(fakes.board);
  });
  r.w.db.exec('DELETE FROM round_runs');
  const start = new RebuildStart({
    runs: r.runs,
    board: r.fakes.board,
    ferrets: r.fakes.loopFerrets,
    limits: r.fakes.limits,
    commands: { reaches: (_lead, path) => path.startsWith('/work/lead') },
    plans,
    nowMs: () => r.fakes.now,
    kick: () => undefined,
  });
  return { r, start, plans, folder };
};

describe('a tiny task starts a loop from three lines', () => {
  it('should refuse a tiny task with no plan, showing three lines that work once they are filled in', async () => {
    const { start } = await starting();

    const refused = await refusal(start.start(LEAD, 'a', 'F12', REQUEST));

    expect(refused.status).toBe(422);
    expect(refused.message).toContain(tinyPlanForm());
    expect(refused.message).toContain('fy round start F12');
    expect(refused.message).toContain('--plan <file>');
    const filled = tinyPlanForm()
      .replace('<what is wanted, in one line>', 'Say hello')
      .replace('<what is true when it is done>', 'hello is said')
      .replace('<the one command that shows G1>', 'bun test packages/x');
    expect(readMakeSpec(filled).ok).toBe(true);
  });

  it('should keep the three lines, start the run and leave them out of the run’s own config', async () => {
    const { r, start, plans } = await starting();

    const row = await start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES });

    expect(row).toMatchObject({ state: 'active', generation: 1 });
    expect(row.config).not.toHaveProperty('plan');
    expect(RoundRunConfigSchema.safeParse(row.config).success).toBe(true);
    expect(await plans.read('F12')).toMatchObject({ text: THREE_LINES.trim(), by: 'fy-lead', at: r.fakes.now });
  });

  it('should still parse a config an older build wrote, and a start that gives no plan', () => {
    expect(RoundRunConfigSchema.safeParse(REBUILD_CONFIG).success).toBe(true);
    expect(RoundStartRequestSchema.safeParse(REQUEST).success).toBe(true);
    expect(RoundStartRequestSchema.safeParse({ ...REQUEST, plan: 'x'.repeat(SHORT_PLAN_LETTERS + 1) }).success).toBe(
      false,
    );
  });

  it('should leave a plan a running loop has untouched when it is started again with other lines', async () => {
    const { start, plans } = await starting();
    await start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES });

    const again = await start.start(LEAD, 'b', 'F12', { ...REQUEST, plan: THREE_LINES.replace('hello', 'goodbye') });

    expect(again.generation).toBe(1);
    expect((await plans.read('F12'))?.text).toBe(THREE_LINES.trim());
  });

  it('should write the lines of a finished run again when it is started again with new ones', async () => {
    const { r, start, plans } = await starting();
    await start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES });
    r.w.db.exec("UPDATE round_runs SET state = 'stopped', ended_at = 9");

    const row = await start.start(LEAD, 'c', 'F12', { ...REQUEST, plan: THREE_LINES.replace('hello', 'goodbye') });

    expect(row.generation).toBeGreaterThan(1);
    expect((await plans.read('F12'))?.text).toContain('goodbye');
  });

  it('should take no lines when the task is not tiny, when the Board has a plan, or when they do not read', async () => {
    const small = await starting(fakes => {
      fakes.task = facts({ size: 'small' });
    });
    expect((await refusal(small.start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES }))).message).toContain(
      'is not a tiny task',
    );

    const boarded = await starting(fakes => {
      fakes.task = facts({ size: 'tiny', clearTiny: true, triaged: true });
    });
    const wins = await refusal(boarded.start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES }));
    expect(wins.message).toContain('has a plan on the Board, and that one wins');
    expect(await boarded.plans.read('F12')).toBeUndefined();

    const bad = await starting();
    const unread = await refusal(bad.start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: '## Goal\n\nSay hello\n' }));
    expect(unread.message).toContain('Done when');
    expect(unread.message).toContain(tinyPlanForm());
    expect(await bad.plans.read('F12')).toBeUndefined();
    expect(await bad.r.runs.get('F12')).toBeUndefined();
  });

  it('should refuse the form as it stands, naming the line nobody filled in', async () => {
    const { start, plans } = await starting();

    const refused = await refusal(start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: tinyPlanForm() }));

    expect(refused.message).toContain('not filled in');
    expect(refused.message).toContain('<the one command that shows G1>');
    expect(await plans.read('F12')).toBeUndefined();
    const half = THREE_LINES.replace('bun test packages/x', '<the one command that shows G1>');
    expect((await refusal(start.start(LEAD, 'b', 'F12', { ...REQUEST, plan: half }))).message).toContain(
      '- run: <the one command that shows G1> (proves G1)',
    );
    expect(unfilledLines(THREE_LINES)).toEqual([]);
  });

  it('should say a second start with other lines was not taken, and say nothing for the same lines', async () => {
    const { start } = await starting();
    await start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES });

    const other = await start.start(LEAD, 'b', 'F12', { ...REQUEST, plan: THREE_LINES.replace('hello', 'goodbye') });
    const same = await start.start(LEAD, 'c', 'F12', { ...REQUEST, plan: THREE_LINES });

    expect(other.reason).toBe('the loop goes on with its first lines; the new ones were not taken');
    expect(same.reason).toBeNull();
  });

  it('should show beside the form how a ferret gets to merge, when no plan was given', async () => {
    const { start } = await starting();

    const refused = await refusal(start.start(LEAD, 'a', 'F12', REQUEST));

    expect(refused.message).toContain('- check: <name on GitHub>');
    expect(refused.message).toContain('otherwise the owner merges');
  });

  it('should write nothing when something else about the start is refused', async () => {
    const { start, plans } = await starting(fakes => {
      fakes.gateRefusal = 'all loops are halted';
    });

    await refusal(start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES }));

    expect(await plans.read('F12')).toBeUndefined();
  });
});

describe('who judged a task tiny', () => {
  const view = (history: readonly { type: string }[], tags: readonly string[] = []) =>
    ({
      id: 'F12',
      projectId: 'unfiled',
      assignee: null,
      owner: 'fy-lead',
      links: { prs: [] },
      history,
      work: {
        kind: 'make',
        stage: 'work',
        triage: {
          size: 'tiny',
          risk: { level: 'low', tags },
          emergency: false,
          discovery: null,
          assumptions: [],
        },
      },
    }) as never;

  it('should call a task tiny only when the Board’s own test holds and a person’s triage stands in its history', () => {
    expect(factsOf(view([{ type: 'created' }, { type: 'triaged' }]))).toMatchObject({ clearTiny: true, triaged: true });
  });

  it('should not call a task tiny that a ferret started or claimed without anybody judging it', () => {
    expect(factsOf(view([{ type: 'created' }, { type: 'started' }]))).toMatchObject({
      clearTiny: true,
      triaged: false,
    });
  });

  it('should not call a task tiny whose risk carries a tag the review tags do not know', () => {
    expect(factsOf(view([{ type: 'triaged' }], ['prod']))).toMatchObject({ clearTiny: false, triaged: false });
  });

  it('should refuse the three lines of a task nobody judged, name a step that works from work, and write no file', async () => {
    const { r, start, plans } = await starting(fakes => {
      fakes.task = facts({ ...NO_PLAN, triaged: false });
    });

    const refused = await refusal(start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES }));

    expect(refused.message).toContain('never judged tiny');
    expect(refused.message).toContain('fy task stage F12 spec --reason');
    expect(refused.message).not.toContain('triage it first');
    expect(await plans.read('F12')).toBeUndefined();
    expect(await r.runs.get('F12')).toBeUndefined();
    const none = await refusal(start.start(LEAD, 'b', 'F12', REQUEST));
    expect(none.message).toContain('fy task stage F12 spec --reason');
    expect(none.message).not.toContain('--plan <file>');
  });

  it('should not ask for the triage again where a file is kept, and take new lines over it', async () => {
    const { start, plans } = await starting(fakes => {
      fakes.task = facts({ ...NO_PLAN, triaged: false });
    });
    await plans.put('F12', { text: THREE_LINES.trim(), by: 'fy-lead', at: 1 });

    const first = await start.start(LEAD, 'a', 'F12', REQUEST);

    expect(first.state).toBe('active');
  });

  it('should take the same task once it was judged', async () => {
    const { start } = await starting();

    expect((await start.start(LEAD, 'a', 'F12', { ...REQUEST, plan: THREE_LINES })).state).toBe('active');
  });
});

describe('the door the short plan comes in by', () => {
  const inner = (over: Partial<ReturnType<typeof facts>>): RoundBoard => {
    const board: Partial<RoundBoard> = {
      facts: async task => facts({ task, ...NO_PLAN, ...over }),
      built: async () => ({ moved: true }),
    };
    return board as RoundBoard;
  };
  const put = async (plans: ShortPlans, task = 'F12') =>
    await plans.put(task, { text: THREE_LINES.trim(), by: 'owner', at: 1 });

  it('should fill a tiny, low risk task that has no plan of the Board’s, with a digest that names no Board version', async () => {
    const { plans } = plansOf();
    await put(plans);

    const read = await plans.over(inner({})).facts('F12');

    expect(read).toMatchObject({ specMarkdown: THREE_LINES.trim(), specApproved: true });
    expect(read?.specDigest).toMatch(/^short:[0-9a-f]{64}$/u);
  });

  it.each([
    ['the Board has a plan', { specMarkdown: SPEC, specApproved: true }],
    ['it is no longer tiny by the Board’s own test', { size: 'small' as const, clearTiny: false }],
  ])('should add nothing when %s', async (_name, over) => {
    const { plans } = plansOf();
    await put(plans);

    const read = await plans.over(inner(over)).facts('F12');

    expect(String(read?.specDigest)).not.toMatch(/^short:/u);
    expect(boardHasPlan(read as never) || read?.specMarkdown === undefined).toBe(true);
  });

  it('should keep a kept plan whatever the history says, because it asks only the Board’s own test', async () => {
    const { plans } = plansOf();
    await put(plans);

    const read = await plans.over(inner({ triaged: false })).facts('F12');

    expect(read?.specMarkdown).toBe(THREE_LINES.trim());
  });

  it('should answer a pass of a short plan without asking the Board, and ask it for any other', async () => {
    const { plans } = plansOf();
    const asked: string[] = [];
    const board = plans.over({ ...inner({}), built: async (_t, _s, spec) => (asked.push(spec), { moved: true }) });

    expect(await board.built('F12', sha(1, 1), 'short:abc')).toEqual({ moved: false, reason: OWNER_GO_MOVES });
    expect(await board.built('F12', sha(1, 1), '3:abc')).toEqual({ moved: true });
    expect(asked).toEqual(['3:abc']);
  });

  it('should say a task moves by itself only when the Board marked it quick', async () => {
    const { plans } = plansOf();
    const board = plans.over(inner({ quick: true }));

    expect(await board.built('F12', sha(1, 1), 'short:abc')).toEqual({ moved: false, reason: TINY_MOVES });
  });

  it('should stop only its own task when its file is damaged', async () => {
    const { plans, folder } = plansOf();
    folder.plant(SHORT_PLANS, '{ not json', 'F12');
    const board = plans.over(inner({}));

    await expect(board.facts('F12')).rejects.toThrow('short plan of F12 cannot be read');
    expect((await board.facts('F13'))?.specMarkdown).toBeUndefined();
  });

  it('should tell tiny from the rest', () => {
    expect(isTiny(facts(NO_PLAN))).toBe(true);
    expect(isTiny(facts({ ...NO_PLAN, clearTiny: false }))).toBe(false);
  });
});

describe('a whole loop on three lines', () => {
  const tiny = async () => {
    const { plans, folder } = plansOf();
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ ...NO_PLAN, quick: true });
      fakes.board = plans.over(fakes.board);
    });
    await plans.put('F12', { text: THREE_LINES.trim(), by: 'fy-lead', at: 1 });
    return { r, plans, folder };
  };

  it('should pass with one builder and one review, and say the task moves by itself', async () => {
    const { r } = await tiny();

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.ran).toEqual(['/loops/F12-g1: bun test packages/x']);
    const board = r.fakes.board;
    const moved = await board.built('F12', sha(1, 1), (await r.round())?.specDigest ?? '');
    expect(moved).toEqual({ moved: false, reason: TINY_MOVES });
    expect(r.fakes.moved).toEqual([]);
    const words = passWords({ runs: r.runs, books: r.books, board, tries: r.fakes.tries });
    const said = (await words({ task: 'F12', generation: 1, round: 1 }, sha(1, 1), moved)) ?? '';
    expect(said).toContain(TINY_MOVES);
    expect(said).not.toContain('move it yourself');
    expect(said).not.toContain('NOT built');
  });

  it('should go on and pass when the history no longer holds the triage, and the judge says yes', async () => {
    const { plans } = plansOf();
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ ...NO_PLAN, quick: true, triaged: false, specMarkdown: undefined });
      fakes.board = plans.over(fakes.board);
      fakes.required = { kind: 'required', names: ['lint'] };
    });
    await plans.put('F12', {
      text: THREE_LINES.trim().replace('(proves G1)', '(proves G1)\n- check: lint (proves G1)'),
      by: 'fy-lead',
      at: 1,
    });
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: sha(1, 1), status: 'pass' }] as never };

    await playOut(r, {});

    expect((await r.run())?.state).toBe('passed');
    const judged = judgePassedOn({
      runs: r.runs,
      rounds: r.rounds,
      board: r.fakes.board,
      ledger: r.ledger,
      ci: r.fakes.ci,
    });
    expect(await judged('F12', sha(1, 1), { repo: 'o/r', base: 'main' })).toBe(true);
  });

  it('should tell the lead that its ferret moves a task the owner let begin with "just do it"', async () => {
    const { r } = await tiny();
    await playOut(r, {});
    r.fakes.task = facts({ ...NO_PLAN, quick: false });
    const board = r.fakes.board;
    const moved = await board.built('F12', sha(1, 1), (await r.round())?.specDigest ?? '');
    const words = passWords({ runs: r.runs, books: r.books, board, tries: r.fakes.tries });

    const said = (await words({ task: 'F12', generation: 1, round: 1 }, sha(1, 1), moved)) ?? '';

    expect(said).toContain('its ferret moves it with fy task stage');
    expect(said).not.toContain('by itself');
    expect(said).not.toContain('NOT built');
  });

  it('should stop with today’s sentence when the task has become larger', async () => {
    const { r } = await tiny();
    await r.tick();
    r.fakes.task = facts({ ...NO_PLAN, size: 'small', clearTiny: false });

    await r.tick();

    expect(await r.run()).toMatchObject({ state: 'stopped' });
    expect((await r.run())?.reason).toContain('the task has no plan');
  });

  it('should stop at once when the lines were never kept (a start that wrote none)', async () => {
    const { plans } = plansOf();
    const r = await rebuildRig(fakes => {
      fakes.task = facts(NO_PLAN);
      fakes.board = plans.over(fakes.board);
    });

    await r.tick();

    expect((await r.run())?.reason).toContain('the task has no plan');
  });
});

describe('fy round start --plan <file>', () => {
  const rig = (readText?: (path: string, limit?: number) => Promise<string>) => {
    const sent: { init: { body?: unknown } }[] = [];
    const err: string[] = [];
    const client = {
      call: async (_route: string, init: never) => {
        sent.push({ init });
        return {
          task: 'F12',
          project: 'unfiled',
          lead: 'fy-lead',
          state: 'active',
          reason: null,
          config: REBUILD_CONFIG,
          startedAt: 1,
          generation: 1,
          endedAt: null,
        };
      },
    } as unknown as PluginClient;
    const io: TerminalIo = { out: () => undefined, err: text => err.push(text), isTty: false };
    const verbs = buildRunVerbs(client, io, readText);
    const options = { folder: '/w', builder: 'a', reviewer: 'b', plan: 'plan.md' };
    return {
      sent,
      err,
      run: async () => await verbs['round start']({ args: ['F12'], options } as unknown as VerbInvocation),
    };
  };

  it('should send the text of the file, never the file name', async () => {
    const r = rig(async () => THREE_LINES);

    expect(await r.run()).toBe(0);
    expect(r.sent[0]?.init.body).toMatchObject({ plan: THREE_LINES });
  });

  it.each([
    ['a shell that cannot read files', undefined, 'cannot read the plan'],
    ['a file that is not there', async () => await Promise.reject(new Error('no file')), 'plan.md cannot be read'],
    ['a file that is far too long', async () => 'x'.repeat(SHORT_PLAN_LETTERS * 4 + 1), 'too long for three lines'],
  ])('should say what is wrong with %s, and send nothing', async (_name, readText, sentence) => {
    const r = rig(readText);

    expect(await r.run()).toBe(2);
    expect(r.err.join('')).toContain(sentence);
    expect(r.sent).toEqual([]);
  });
});
