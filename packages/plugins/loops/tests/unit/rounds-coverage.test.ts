import { describe, expect, test } from 'bun:test';
import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { readMakeSpec } from '../../contract/index.ts';
import {
  boardAdapter,
  ciAdapter,
  commandsAdapter,
  ferretsAdapter,
  limitsAdapter,
  makersAdapter,
  wakeAdapter,
} from '../../daemon/lib/rounds/adapters.ts';
import { builderPrompt, fixerPrompt, reviewerPrompt } from '../../daemon/lib/rounds/prompts.ts';
import { buildRunVerbs } from '../../../rounds/cli/lib/run-commands.ts';
import type { CommandResult, RoundCommands } from '../../daemon/lib/rounds/ports.ts';
import { HEAD_A, SPEC, digestOf, facts, pr } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, type Rig, toReviewing as reviewingOn } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

/** A Placement that runs the command as given: the lead's limits are there, and add nothing the test cares about. */
const PASS_THROUGH = { place: async (_ferret: string, argv: readonly string[]) => ok(argv) } as never;

/** A fake spawn's answer to git (the checkout of the commit and its removal). */
const GIT_OK = async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' });

/** One command in a snapshot of a commit: opened, run, closed. */
const exec = async (
  commands: RoundCommands,
  input: { lead: string; folder: string; command: string; timeoutMs: number },
): Promise<CommandResult> => {
  const snapshot = await commands.open(input.lead, input.folder, HEAD_A);
  if (!snapshot.ok) return { exitCode: null, timedOut: false, tail: snapshot.error };
  try {
    return await snapshot.value.run({ command: input.command, timeoutMs: input.timeoutMs });
  } finally {
    await snapshot.value.close();
  }
};

const spec = (done: string, built: string): string => `## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

describe('the spec reader refuses what is too big', () => {
  test('more goals, checks, or longer words than the limits are each refused', () => {
    const goals = Array.from({ length: 51 }, (_, i) => `- G${String(i + 1)}: x`).join('\n');
    expect(readMakeSpec(spec(goals, '- run: x (proves G1)')).ok).toBe(false);
    const checks = Array.from({ length: 31 }, (_, i) => `- run: c${String(i)} (proves G1)`).join('\n');
    const many = readMakeSpec(spec('- G1: a', checks));
    if (many.ok) throw new Error('expected a refusal');
    expect(many.error.join(' ')).toContain('at most 30');
    const longCommand = readMakeSpec(spec('- G1: a', `- run: ${'x'.repeat(2001)} (proves G1)`));
    if (longCommand.ok) throw new Error('expected a refusal');
    expect(longCommand.error.join(' ')).toContain('longer than 2000');
    const longName = readMakeSpec(spec('- G1: a', `- check: ${'n'.repeat(201)} (proves G1)`));
    if (longName.ok) throw new Error('expected a refusal');
    expect(longName.error.join(' ')).toContain('longer than 200');
  });
});

describe('what each role is told', () => {
  test('a fixer with no open needs is told to read the round; a reviewer of a performance task is told which parameters count', () => {
    expect(fixerPrompt('F12', 3, [])).toContain('fy round show F12');
    expect(builderPrompt('F12', 1)).toContain('PUSH');
    const prompt = reviewerPrompt({
      task: 'F12',
      n: 1,
      head: HEAD_A,
      reviewers: 1,
      lenses: ['spec-fit', 'performance'],
      performance: { ranked: ['latency', 'cost'], mode: 'absolute' },
      openIssues: ['iss-1'],
    });
    expect(prompt).toContain('latency, cost; absolute');
    expect(prompt).toContain('iss-1');
    expect(prompt).toContain(`--sha ${HEAD_A}`);
    expect(prompt).not.toContain('THE BORDER OF THIS TASK');
  });
});

describe('what other plugins tell a reviewer', () => {
  test('stands in the prompt, asked for this task and its project, with how to send what breaks it', async () => {
    const r = await rig();
    r.fakes.border = 'F12 stays on the shelf Tea.';
    await reviewingOn(r, HEAD_A);
    const prompt = r.fakes.started.find(each => each.requestId.includes('reviewer'))?.prompt ?? '';
    expect(prompt).toContain('THE BORDER OF THIS TASK. What it calls a finding you send with `--evidence rule:');
    expect(prompt).toContain('\nF12 stays on the shelf Tea.\n\nWhen you are done');
    expect(r.fakes.borderAsked).toEqual([['F12', 'unfiled']]);
  });
});

describe('the status words', () => {
  test('a run with no repository prints without a repo line', async () => {
    const out: string[] = [];
    const row = {
      task: 'F12',
      project: 'unfiled',
      lead: 'fy-lead',
      state: 'stopped',
      reason: 'enough',
      config: { folder: '/w', runtimes: { builder: 'a', reviewers: ['b'] } },
      startedAt: 1,
      endedAt: 2,
      generation: 1,
    };
    const verbs = buildRunVerbs(
      { call: async () => row } as never,
      { out: (t: string) => out.push(t), err: () => undefined, isTty: false } as never,
    );
    await verbs['round status']({ args: ['F12'], options: {} } as never);
    expect(out[0]).toContain('stopped  (enough)');
    expect(out[0]).not.toContain('repo');
  });
});

/** Plants a round straight into the rows, as a crashed or older runner could have left it. */
const plant = (r: Rig, state: string, checkpoint: string | null, head: string | null = HEAD_A): void => {
  r.w.db.exec(
    'INSERT INTO rounds (task, n, head_sha, state, started_at, checkpoint, spec_digest) VALUES (?, 1, ?, ?, 1, ?, ?)',
    ['F12', head, state, checkpoint, digestOf(SPEC)],
  );
};

describe('the runner on rows that are not what it wrote', () => {
  test.each(['reviewing', 'judging'])(
    'a %s round with no readable checkpoint is missed, not guessed at',
    async state => {
      const r = await rig();
      plant(r, state, '{"not":"a checkpoint"}');
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(true);
    },
  );

  test('a spec that stops reading mid-run stops the run', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.task = facts({ specMarkdown: '# nothing' });
    await r.ticks(1);
    expect((await r.run())?.reason).toContain('can no longer be read');
  });

  test('the project ceiling alone holds a start back', async () => {
    const r = await rig(CONFIG, f => {
      f.ceiling = { machine: 99, project: 0 };
    });
    await r.ticks(3);
    expect(r.fakes.started).toEqual([]);
  });

  test('a reviewer that never speaks is stopped when the time is up, and the round is missed', async () => {
    const r = await rig();
    await toReviewing(r);
    r.fakes.advance(46 * 60_000);
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'reviewer-0'));
  });

  test('a live reviewer is stopped when the other one ended silent and the round is missed', async () => {
    const r = await rig({ ...CONFIG, runtimes: { builder: 'a', reviewers: ['b', 'c'] } }, f => {
      f.task = facts({ size: 'medium' });
    });
    await toReviewing(r);
    await r.ticks(2);
    r.fakes.end(r.fakes.ferretOf(1, 'reviewer-0'));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
    expect(r.fakes.stopped).toContain(r.fakes.ferretOf(1, 'reviewer-1'));
  });

  test('a performance spec that went blank while judging stops the run', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    await r.ticks(1); // judging
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    r.fakes.task = facts({ performance: { params: [' '], mode: 'felt' } });
    await r.ticks(1);
    expect((await r.run())?.state).toBe('stopped');
  });

  test('a pass the Board does not count is said, with the reason, and code reading is listed as unverified', async () => {
    const r = await rig();
    r.fakes.passResult = { refused: 'F12 holds a newer spec' };
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready', [
      { ...NEED, evidence: [{ kind: 'code-reading', detail: 'looks off' }] },
    ]);
    await r.ticks(1); // a verifier is started for the code-reading finding
    r.fakes.end(r.fakes.ferretOf(1, 'verify-fnd-1')); // and ends with no proof: the finding stays a note
    await r.ticks(3);
    const told = r.fakes.sent.find(each => each.sendId === 'round:F12:g1:1:pass');
    expect(told?.message).toContain('The Board does NOT count it (F12 holds a newer spec)');
    expect(told?.message).toContain('1 small note: fy round show F12');
  });

  test('a round with only a low finding passes in round 1 with no verifier, and the pass says how many small notes were left', async () => {
    const r = await rig();
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    const reviewer = await toReviewing(r);
    await review(r, reviewer, 1, HEAD_A, 'ready', [
      {
        ...NEED,
        severity: 'low',
        evidence: [{ kind: 'code-reading', detail: 'a comment is above the wrong function' }],
      },
    ]);
    await r.ticks(3);
    expect((await r.run())?.state).toBe('passed');
    expect(() => r.fakes.ferretOf(1, 'verify-fnd-1')).toThrow('no verify-fnd-1 was started');
    const told = r.fakes.sent.find(each => each.sendId === 'round:F12:g1:1:pass');
    expect(told?.message).toContain('1 small note: fy round show F12');
    expect(told?.message).toContain('fy round show F12');
    // The count is made when it is told: the stored pass message has no key an older build does not know (it would refuse the row).
    const stored = (await r.ledger.outboxOf('F12')).find(row => row.kind === 'pass');
    expect(stored?.message.type).toBe('pass');
    expect(Object.keys(stored?.message ?? {})).not.toContain('small');
  });

  describe('what the pass notice says of the pull request', () => {
    const MINE = 'https://github.com/o/r/pull/9';
    /** The notice the lead gets when the first round passes on HEAD_A, for a task whose live PRs are `prs`. */
    const noticeFor = async (prs: ReturnType<typeof pr>[]): Promise<string> => {
      const r = await rig(undefined, fakes => {
        fakes.task = facts({ prs });
      });
      r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
      await review(r, await toReviewing(r), 1, HEAD_A, 'ready');
      await r.ticks(3);
      return r.fakes.sent.find(each => each.sendId === 'round:F12:g1:1:pass')?.message ?? '';
    };

    test('names the run’s own PR when repository, branch and the checked head agree', async () => {
      expect(await noticeFor([pr(MINE, { revision: HEAD_A })])).toContain(`PR: ${MINE}.`);
    });

    test('says there is no live PR when the task has none', async () => {
      const notice = await noticeFor([]);
      expect(notice).toContain('No pull request is linked.');
      expect(notice).not.toContain('unclear');
    });

    test('says which when the task HAS PRs and none can be tied to this run: it does not claim there are none', async () => {
      const notice = await noticeFor([pr(MINE), pr('https://github.com/o/other/pull/8', { revision: HEAD_A })]);
      expect(notice).toContain('Its pull request is unclear: find it.');
      expect(notice).not.toContain('No pull request');
    });
  });

  test('a store failure that is not a reused request id is not dressed up as one', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    r.runs.start = async () => {
      throw new Error('the disk is gone');
    };
    const request = { folder: '/work/lead', runtimes: CONFIG.runtimes, repo: CONFIG.repo, branch: CONFIG.branch };
    await expect(
      r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'a', 'F12', request as never),
    ).rejects.toThrow('the disk is gone');
  });

  test('a lead that asks again with another request body is told the id was used', async () => {
    const r = await rig();
    await r.w.db.exec('DELETE FROM round_runs');
    const request = { folder: '/work/lead', runtimes: CONFIG.runtimes, repo: CONFIG.repo, branch: CONFIG.branch };
    await r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'same', 'F12', request as never);
    await r.runner.stopRun((await r.run()) as never, 'again');
    let status = 0;
    try {
      await r.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'same', 'F12', {
        ...request,
        folder: '/work/lead/other',
      } as never);
    } catch (error) {
      status = (error as { status: number }).status;
    }
    expect(status).toBe(409);
  });
});

async function toReviewing(r: Rig): Promise<string> {
  await r.ticks(2);
  r.fakes.end(r.fakes.ferretOf(1, 'builder'));
  r.fakes.head = ok(HEAD_A);
  await r.ticks(2);
  return r.fakes.ferretOf(1, 'reviewer-0');
}

describe('the wiring', () => {
  test('the job ticks the runner, and a run that cannot be stepped is warned about and left alone', async () => {
    const w = await world();
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    await w.host.runJob('loops-rounds');
    expect(w.db.rows<{ state: string }>('SELECT state FROM round_runs')[0]?.state).toBe('active');
    await w.host.stop();
  });
});

describe('the adapters over the plugins', () => {
  test('the makers adapter names a runtime’s model provider, else its harness; an unknown runtime has none; a plugin that is off throws', async () => {
    const catalog = [
      { id: 'glm-code', harness: 'claude-code', models: { catalog: { id: 'zai' } } },
      { id: 'claude-plain', harness: 'claude-code' },
    ];
    const makers = makersAdapter(() => ({ catalog: async () => catalog }) as never);
    expect(await makers.makerOf('glm-code')).toBe('zai');
    expect(await makers.makerOf('claude-plain')).toBe('claude-code');
    expect(await makers.makerOf('nothing')).toBeUndefined();
    await expect(makersAdapter(() => undefined).makerOf('x')).rejects.toThrow('Runtimes is not running');
  });

  test('the board adapter reads facts, writes a note as the lead, and says when the pass cannot be told', async () => {
    const acted: unknown[] = [];
    const view = {
      id: 'F12',
      projectId: 'unfiled',
      assignee: null,
      owner: 'fy-lead',
      links: { prs: [] },
      work: undefined,
    };
    const api = {
      card: async (id: string) => (id === 'F12' ? view : undefined),
      act: async (...args: unknown[]) => void acted.push(args),
    };
    const adapter = boardAdapter(() => api as never);
    expect((await adapter.facts('F12'))?.holder).toBe('fy-lead');
    expect(await adapter.facts('F99')).toBeUndefined();
    // a Board with no Work operations is not answering: the pass is owed again, never read as a refusal
    await expect(adapter.passed('F12', HEAD_A, '1:digest')).rejects.toThrow('not running');
    await adapter.note('F12', 'fy-lead', 'x'.repeat(3000));
    expect((acted[0] as unknown[])[0]).toBe('fy-lead');
    expect(((acted[0] as unknown[])[2] as { text: string }).text.length).toBe(2000);
    // The owner's own "no loop" is the Board's to tell; a Board that is not there says none.
    const kept = boardAdapter(
      () => ({ work: { ownerSaidNoLoop: async (id: string) => (id === 'F12' ? 'no loop' : undefined) } }) as never,
    );
    expect(await kept.ownerSaidNoLoop('F12')).toBe('no loop');
    expect(await kept.ownerSaidNoLoop('F13')).toBeUndefined();
    expect(await boardAdapter(() => undefined).ownerSaidNoLoop('F12')).toBeUndefined();
    await expect(boardAdapter(() => undefined).facts('F12')).rejects.toThrow('not running');
    await boardAdapter(() => undefined).note('F12', 'fy-lead', 'x');
  });

  test('the ferrets adapter starts under the lead by the loop, and reads standing from the state', async () => {
    const starts: unknown[][] = [];
    const states = new Map<string, string>([
      ['a', 'working'],
      ['b', 'stopped'],
    ]);
    const stops: unknown[][] = [];
    const api = {
      start: async (...args: unknown[]) => {
        starts.push(args);
        return starts.length === 1 ? ok('fy-new') : { ok: false, error: { reason: 'no runtime' } };
      },
      get: async (id: string) => (states.has(id) ? { state: states.get(id) } : undefined),
      stop: async (...args: unknown[]) => void stops.push(args),
    };
    const adapter = ferretsAdapter(api as never);
    const request = { requestId: 'r', lead: 'fy-lead', folder: '/w', runtime: 'rt', title: 't', prompt: 'p' };
    expect(await adapter.start(request)).toEqual(ok({ ferret: 'fy-new' }));
    expect(starts[0]?.[0]).toMatchObject({ by: 'loop', parent: 'fy-lead', role: 'helper', options: { mode: 'auto' } });
    expect(starts[0]?.[1]).toEqual({ kind: 'agent', ferret: 'fy-lead' });
    expect(starts[0]?.[2]).toEqual({ requestId: 'r' });
    expect((await adapter.start(request)).ok).toBe(false);
    expect(await adapter.standing('a')).toBe('live');
    expect(await adapter.standing('b')).toBe('ended');
    expect(await adapter.standing('z')).toBe('gone');
    // not found is GONE only with every record loaded; a roster still loading (or an unreadable record) is unknown
    expect(await adapter.leadStanding('a')).toBe('live');
    // a roster that cannot say it is complete (no `rosterComplete`) is not known yet
    expect(await adapter.leadStanding('z')).toBe('unknown');
    expect(await ferretsAdapter({ ...api, rosterComplete: async () => true } as never).leadStanding('z')).toBe('gone');
    expect(await ferretsAdapter({ ...api, rosterComplete: async () => false } as never).leadStanding('z')).toBe(
      'unknown',
    );
    expect(
      await ferretsAdapter({
        ...api,
        rosterComplete: async () => {
          throw new Error('unreadable');
        },
      } as never).leadStanding('z'),
    ).toBe('unknown');
    // the roster is asked FIRST: one that completes DURING the lookup may have missed the lead, so it is not known yet
    let complete = false;
    const completing = ferretsAdapter({
      ...api,
      get: async (id: string) => {
        complete = true;
        return await (api as { get: (id: string) => Promise<unknown> }).get(id);
      },
      rosterComplete: async () => complete,
    } as never);
    expect(await completing.leadStanding('z')).toBe('unknown');
    expect(await completing.leadStanding('z')).toBe('gone');
    await adapter.stop('a', 'why');
    expect(stops[0]).toEqual(['a', 'polite', 'why']);
  });

  test('the CI adapter, the wake adapter and the limits adapter ask the plugin behind them', async () => {
    const pulls = {
      checksOn: async () => ({ kind: 'read', checks: [] }),
      requiredChecks: async () => ({ kind: 'unprotected' }),
    };
    const ci = ciAdapter(() => pulls as never);
    expect(await ci.checksOn('p', { owner: 'o', name: 'r' }, HEAD_A)).toEqual({ kind: 'read', checks: [] });
    expect(await ci.required('p', { owner: 'o', name: 'r' }, 'b')).toEqual({ kind: 'unprotected' });
    await expect(ciAdapter(() => undefined).required('p', { owner: 'o', name: 'r' }, 'b')).rejects.toThrow(
      'Pulls is not running',
    );

    const warned: string[] = [];
    let reply: unknown = { ok: true };
    const wake = wakeAdapter(
      () => ({ send: async () => reply }) as never,
      what => warned.push(what),
    );
    expect(await wake.send('fy-lead', 's', 'm')).toBe(true);
    reply = { ok: false, error: { code: 'forbidden' } };
    expect(await wake.send('fy-lead', 's', 'm')).toBe(false);
    expect(warned).toEqual(['a round message was refused']);
    expect(
      await wakeAdapter(
        () => undefined,
        () => undefined,
      ).send('fy-lead', 's', 'm'),
    ).toBe(false);

    const limits = limitsAdapter({
      reconciler: { startGate: async () => ({ open: true as const }) },
      machine: () => ({ concurrentRuns: 3 }) as never,
      project: () => undefined,
    });
    expect(limits.ceiling('p')).toEqual({ machine: 3, project: 4 });
    expect(limits.roleMs('p')).toBe(Number.POSITIVE_INFINITY); // no file: a role has only its own clock
    expect(await limits.gate('p')).toEqual({ open: true });
    const defaults = limitsAdapter({
      reconciler: { startGate: async () => ({ open: true as const }) },
      machine: () => undefined,
      project: () => ({ concurrentRuns: 2, run: { minutes: 5 } }) as never,
    });
    expect(defaults.ceiling('p')).toEqual({ machine: 8, project: 2 });
    expect(defaults.roleMs('p')).toBe(300_000);
  });
});

describe('a command that outlives its pipes or breaks its stream', () => {
  const clock = () => {
    const timers: (() => void)[] = [];
    return {
      clock: {
        after: (_d: unknown, fn: () => void) => {
          timers.push(fn);
          return () => undefined;
        },
      } as unknown as Clock,
      timers,
    };
  };
  const root = { resolve: (name: string) => ok(name === '' ? '/w' : `/w/${name}`) } as never;

  test('a stream that errors ends the reading with what was read; a kill that throws is ignored', async () => {
    const broken = new ReadableStream<Uint8Array>({ start: c => c.error(new Error('boom')) });
    const time = clock();
    let end!: (code: number) => void;
    const exited = new Promise<number>(resolve => {
      end = resolve;
    });
    const spawn = {
      run: GIT_OK,
      start: () => ({
        stdout: broken,
        stderr: new ReadableStream({ start: c => c.close() }),
        exited,
        kill: () => {
          throw new Error('gone');
        },
      }),
    } as unknown as SpawnPort;
    const commands = commandsAdapter({
      spawn,
      clock: time.clock,
      work: () => root,
      placement: () => PASS_THROUGH,
      commandName: () => 'its',
    });
    const pending = exec(commands, { lead: 'l', folder: '/w', command: 'x', timeoutMs: 1 });
    await new Promise(resolve => setTimeout(resolve, 5));
    time.timers[0]?.(); // the timeout: its kill throws and is ignored
    end(3);
    expect(await pending).toEqual({ exitCode: 3, timedOut: true, tail: '' });
  });

  test('a grandchild holding the pipe open past the grace is given up on: the group is killed and what was read stands', async () => {
    const time = clock();
    const killed: string[] = [];
    let cancelled = false;
    const open = new ReadableStream<Uint8Array>({
      pull: () => new Promise(() => undefined),
      cancel: () => {
        cancelled = true;
      },
    });
    const spawn = {
      run: GIT_OK,
      start: () => ({
        stdout: open,
        stderr: new ReadableStream({ start: c => c.close() }),
        exited: Promise.resolve(0),
        kill: (s: string) => void killed.push(s),
      }),
    } as unknown as SpawnPort;
    const commands = commandsAdapter({
      spawn,
      clock: time.clock,
      work: () => root,
      placement: () => PASS_THROUGH,
      commandName: () => 'its',
    });
    const pending = exec(commands, { lead: 'l', folder: '/w', command: 'x', timeoutMs: 1000 });
    await new Promise(resolve => setTimeout(resolve, 5));
    time.timers.at(-1)?.(); // the pipe grace runs out
    const result = await pending;
    expect(result.exitCode).toBe(0);
    expect(killed).toContain('SIGKILL');
    expect(cancelled).toBe(true);
  });
});
