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
  wakeAdapter,
} from '../../daemon/lib/rounds/adapters.ts';
import { buildRunVerbs } from '../../cli/lib/run-commands.ts';
import type { CommandResult, RoundCommands } from '../../daemon/lib/rounds/ports.ts';
import { HEAD_A } from '../support/rounds-facts.ts';
import { CONFIG } from '../support/rounds-rig.ts';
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

describe('the wiring', () => {
  test('the job of the loop ends a run of the loop that is gone', async () => {
    const w = await world();
    w.db.exec(
      "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'active', NULL, ?, 1)",
      [JSON.stringify(CONFIG)],
    );
    const read = () => w.db.rows<{ state: string; reason: string | null }>('SELECT state, reason FROM round_runs')[0];
    await w.host.runJob('loops-rebuild');
    // The job only sets the steps going; the step itself ends the run a moment later.
    for (let spent = 0; spent < 100 && read()?.state === 'active'; spent += 1)
      await new Promise(resolve => setTimeout(resolve, 10));
    const old = read();
    expect(old?.state).toBe('stopped');
    expect(old?.reason).toStartWith('an update took this older kind of loop away');
    await w.host.stop();
  });
});

describe('the adapters over the plugins', () => {
  test('the board adapter reads facts, writes a note as the lead, and says the stage move is not there', async () => {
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
    await expect(adapter.built('F12', HEAD_A, '1:digest')).rejects.toThrow('not running');
    await adapter.note('F12', 'fy-lead', 'x'.repeat(3000));
    expect((acted[0] as unknown[])[0]).toBe('fy-lead');
    expect(((acted[0] as unknown[])[2] as { text: string }).text.length).toBe(2000);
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

  test('the CI adapter asks Pulls, and a Pulls that is off is no answer', async () => {
    const pulls = {
      checksOn: async () => ({ kind: 'read', checks: [] }),
      requiredChecks: async () => ({ kind: 'unprotected' }),
    };
    const repo = { owner: 'o', name: 'r' };
    const ci = ciAdapter(() => pulls as never);
    expect(await ci.checksOn('p', repo, HEAD_A)).toEqual({ kind: 'read', checks: [] });
    expect(await ci.required('p', repo, 'b')).toEqual({ kind: 'unprotected' });
    await expect(ciAdapter(() => undefined).required('p', repo, 'b')).rejects.toThrow('Pulls is not running');
  });

  test('the wake adapter and the limits adapter ask the plugin behind them', async () => {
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
    expect(await limits.gate('p')).toEqual({ open: true });
    const defaults = limitsAdapter({
      reconciler: { startGate: async () => ({ open: true as const }) },
      machine: () => undefined,
      project: () => ({ concurrentRuns: 2, run: { minutes: 5 } }) as never,
    });
    expect(defaults.ceiling('p')).toEqual({ machine: 8, project: 2 });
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
    const commands = commandsAdapter({ spawn, clock: time.clock, work: () => root, placement: () => PASS_THROUGH });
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
    const commands = commandsAdapter({ spawn, clock: time.clock, work: () => root, placement: () => PASS_THROUGH });
    const pending = exec(commands, { lead: 'l', folder: '/w', command: 'x', timeoutMs: 1000 });
    await new Promise(resolve => setTimeout(resolve, 5));
    time.timers.at(-1)?.(); // the pipe grace runs out
    const result = await pending;
    expect(result.exitCode).toBe(0);
    expect(killed).toContain('SIGKILL');
    expect(cancelled).toBe(true);
  });
});
