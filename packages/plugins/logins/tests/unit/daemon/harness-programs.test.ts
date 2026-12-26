/**
 * WHERE A SIGN-IN FINDS ITS HARNESS (`logins.harness-programs`), end to end through the host.
 *
 * The owner's first install: the setup installed Claude Code as Ferretry's own copy (on no `PATH`) and said so, and the next
 * page's sign-in started the bare name `claude` and failed with the system's own sentence. The provider here stands where
 * the Claude Code plugin stands; that plugin's own answer is tested with it.
 */
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { describe, expect, test } from 'bun:test';
import {
  type HarnessLoginFlow,
  type HarnessProgram,
  type HarnessProgramSource,
  HarnessProgramSchema,
  harnessProgramOf,
  LoginsHarnessPrograms,
} from '../../../contract/index.ts';
import { harnessProgram } from '../../../daemon/features/programs.ts';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

/** The host’s own admission: the sign-in routes ask where the caller stands. */
const gate = new StandInAdmission(() => ownerStanding());

const PINNED = '/home/you/.ferretry/state/claude-code/downloads/claude-code/2.1.353/package/claude';

/** A plugin standing where Claude Code stands: it fills the slot with `source`. */
const claudeCode = (source: HarnessProgramSource) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: LoginsHarnessPrograms, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'logins.harness-programs:claude-code': source } }) as never },
  );

/** A machine whose `PATH` has no harness: a bare name fails exactly as Bun fails it, and a path runs and waits. */
const machine = () => {
  const started: string[] = [];
  const start = (program: string): ChildHandle => {
    if (!program.startsWith('/')) throw new Error(`Executable not found in $PATH: "${program}"`);
    started.push(program);
    const { promise: exited, resolve: end } = Promise.withResolvers<number>();
    // Both pipes close with the child, as a real one's do: the sign-in reads them to the end.
    const silent = () => new ReadableStream<Uint8Array>({ start: pipe => void exited.then(() => pipe.close()) });
    return {
      pid: 1,
      stdout: silent(),
      stderr: silent(),
      write: () => undefined,
      kill: () => end(143),
      exited,
      pipes: [],
      closePipes: () => undefined,
    };
  };
  return { started, start };
};

async function signIn(source: HarnessProgramSource | undefined) {
  const world = machine();
  const host = await testHost({
    plugins: source === undefined ? [daemon] : [daemon, claudeCode(source)],
    gate,
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins: { 'claude-login': { harness: 'claude-code', store: 'ferretry' } } },
    start: world.start,
  });
  const start = async () => {
    const answer = await host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'claude-login' } });
    expect(answer.status).toBe(200);
    const { flowId } = answer.json<HarnessLoginFlow>();
    for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    return (await host.request('GET', `/v1/logins/sign-in/${flowId}`)).json<HarnessLoginFlow>();
  };
  return { ...world, host, start };
}

describe('a sign-in runs the program its harness plugin locates', () => {
  test('a tool installed after the first try is run at the next one, by its path, with nothing restarted', async () => {
    let at: HarnessProgram = { found: false };
    const world = await signIn({ locate: async () => at });
    try {
      expect(await world.start()).toMatchObject({
        state: 'failed',
        reason: 'Claude Code is not on this machine yet.',
        missingTool: true,
      });
      at = { found: true, path: PINNED };
      expect((await world.start()).state).toBe('starting');
      expect(world.started).toEqual([PINNED]);
    } finally {
      await world.host.stop();
    }
  });

  test('with nobody to ask, a name the system does not find is said in words, never in the system’s own sentence', async () => {
    const world = await signIn(undefined);
    try {
      const flow = await world.start();
      expect(flow).toMatchObject({ state: 'failed', missingTool: true });
      expect(JSON.stringify(flow)).not.toContain('$PATH');
    } finally {
      await world.host.stop();
    }
  });
});

describe('the answer of the slot', () => {
  const locate = async (source: HarnessProgramSource | 'unavailable') =>
    await harnessProgram({ provider: () => source } as never)('codex');

  test('a file the config names that will not run is said with the key to correct, and nothing else is run', async () => {
    expect(await locate({ locate: async () => ({ found: false, named: '/opt/codex' }) })).toEqual({
      found: false,
      reason: 'Ferretry is told to run Codex from /opt/codex, and nothing there runs.',
      remedy: 'Correct `binary` in config/harness-codex.yaml, or remove it, then look again.',
    });
  });

  test('a file of another name, which a sign-in may not run, is said with the key to correct, never "install it again"', async () => {
    expect(await locate({ locate: async () => ({ found: true, path: '/opt/codex-0.170' }) })).toEqual({
      found: false,
      reason: 'Ferretry is told to run Codex from /opt/codex-0.170, and a sign-in can only run a file named codex.',
      remedy: 'Correct `binary` in config/harness-codex.yaml, or remove it, then look again.',
    });
  });

  test('a lookup that throws, or answers anything but a path, reads as absent', async () => {
    const absent = { found: false, reason: 'Codex is not on this machine yet.' };
    expect(
      await locate({
        locate: async () => {
          throw new Error('spawn failed /secret/place');
        },
      }),
    ).toMatchObject(absent);
    expect(await locate({ locate: async () => ({ found: true, path: 'codex' }) })).toMatchObject(absent);
  });

  test('with the harness’s plugin off the bare name is run, as before', async () => {
    expect(await locate('unavailable')).toEqual({ found: true, path: 'codex' });
  });

  test('each of a harness plugin’s three answers has one meaning here', () => {
    const answers = [
      harnessProgramOf({ outcome: 'located', path: PINNED }),
      harnessProgramOf({ outcome: 'override-absent', path: '/opt/claude' }),
      harnessProgramOf({ outcome: 'absent' }),
    ];
    expect(answers).toEqual([{ found: true, path: PINNED }, { found: false, named: '/opt/claude' }, { found: false }]);
    for (const answer of answers) expect(HarnessProgramSchema.parse(answer)).toEqual(answer);
  });
});
