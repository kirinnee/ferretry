import { afterEach, describe, expect, test } from 'bun:test';
import type { Harness, RunSpec } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import type { LaunchRecordSource } from '@ferretry/plugin-conversation/contract';
import type { McpLaunchNamesSource } from '@ferretry/plugin-mcp/contract';
import type { CodexApi } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { registeredCodex } from '../support/registered.ts';

/**
 * What the daemon says about a ferret's CURRENT launch (`recordedLaunch`): the proof a Codex pane call is the live
 * process's. The route, the launch's identity and WHERE in the conversation file this launch began; nothing else.
 */
const ENV = {} as RunSpec['env'];
const FERRET = ferretId('f1');
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function world() {
  const box = registeredCodex();
  cleanups.push(box.cleanup);
  const half = box.buildHalf();
  const harness = half.hooks['harnesses:codex'] as Harness;
  const codex = (half.provides as { codex: CodexApi }).codex;
  // Conversation reads the record through the hook this plugin provides (it names no Codex port); the port answers the same.
  const source = half.hooks['conversation.launch-record:codex'] as LaunchRecordSource;
  return { box, harness, codex, recorded: async () => await source.recordedLaunch(FERRET) };
}

const line = (type: string, payload: unknown) =>
  `${JSON.stringify({ timestamp: '2026-10-20T09:00:00.000Z', type, payload })}\n`;
const rollout = (id: string, home: string) =>
  line('session_meta', {
    id,
    cwd: '/work/project',
    runtime_workspace_roots: [`${home}/codex-correlation/unreachable`],
  }) + line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] });

describe('Conversation reads the launch record through a hook, not through a use of this plugin', () => {
  test('the manifest takes conversation.launch-record under its one key and Conversation is not a use of it', () => {
    expect(
      manifest.hooks?.takes?.some(
        take => take.hook.name === 'conversation.launch-record' && 'key' in take && take.key === 'codex',
      ),
    ).toBe(true);
    expect(Object.keys(manifest.uses ?? {})).not.toContain('conversation');
  });

  test('the hook and the port answer the same record', async () => {
    const { box, harness, codex, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toEqual(await codex.recordedLaunch?.(FERRET));
    expect(await recorded()).toMatchObject({ channel: 'typed' });
  });
});

describe('what counts for a ferret is compared on the login Ferrets says it is on', () => {
  test('its own login has a provider: current on that login, and changed when Ferrets names none', async () => {
    const { box, harness } = world();
    const logins = fakeLogins();
    logins.setTemplates([
      {
        id: 'own',
        kind: 'templates',
        harness: 'codex',
        env: { PROVIDER_API_KEY: '${secret:OWN_KEY}' },
        codexProvider: {
          id: 'own',
          name: 'Own',
          baseUrl: 'https://llm.example.test/v1',
          keyVariable: 'PROVIDER_API_KEY',
          model: 'own-model',
        },
      } as never,
    ]);
    box.onLogin('own', logins);
    await harness.start({ ...box.spec('f1'), runtime: 'runtime', login: 'own' }, box.runner, ENV);
    expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    box.onLogin(undefined, logins);
    expect(await harness.launchSettings?.(FERRET)).toMatchObject({ kind: 'drifted' });
  });
});

describe('the recorded launch says where in the conversation this launch began', () => {
  test('a fresh start began at the start of the file it will create', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed', rollout: { position: 0 } });
    expect((await recorded())?.rollout).not.toHaveProperty('conversation');
  });

  test('a resume began at the length the conversation file already had, before the process started', async () => {
    const { box, harness, recorded } = world();
    const spec = box.spec('f1');
    const file = `${spec.home}/sessions/2026/10/20/rollout-2026-10-20T09-00-00-conv-1.jsonl`;
    const held = rollout('conv-1', spec.home);
    box.files.set(file, held);
    await harness.resume(spec, box.runner, ENV, 'conv-1');
    expect(await recorded()).toMatchObject({ rollout: { conversation: 'conv-1', position: held.length } });
  });

  test('a conversation held by two files has no one length to start from, so no position is recorded', async () => {
    const { box, harness, recorded } = world();
    const spec = box.spec('f1');
    for (const day of ['20', '21'])
      box.files.set(
        `${spec.home}/sessions/2026/10/${day}/rollout-2026-10-${day}T09-00-00-conv-1.jsonl`,
        rollout('conv-1', spec.home),
      );
    await harness.resume(spec, box.runner, ENV, 'conv-1');
    expect((await recorded())?.rollout).toBeUndefined();
  });

  test("a pooled ferret resumes a conversation in the shared pool and starts from that file's length", async () => {
    const { box, harness, recorded } = world();
    box.poolSessions();
    const spec = box.spec('f1');
    const held = rollout('conv-1', spec.home);
    box.files.set(`${box.pool}/sessions/2026/10/20/rollout-2026-10-20T09-00-00-conv-1.jsonl`, held);
    await harness.resume(spec, box.runner, ENV, 'conv-1');
    expect((await recorded())?.rollout).toEqual({ conversation: 'conv-1', position: held.length });
  });

  test('a resume whose conversation file cannot be found records no position (nothing is proved)', async () => {
    const { box, harness, recorded } = world();
    await harness.resume(box.spec('f1'), box.runner, ENV, 'conv-1');
    expect(await recorded()).toBeDefined();
    expect((await recorded())?.rollout).toBeUndefined();
  });
});

describe('a fresh start whose baseline did not see every rollout proves no position', () => {
  test('a rollout head that could not be read leaves the baseline incomplete: no position is recorded', async () => {
    const { box, harness, recorded } = world();
    const spec = box.spec('f1');
    box.files.set(`${spec.home}/sessions/2026/10/20/rollout-2026-10-20T09-00-00-damaged.jsonl`, 'not a rollout header');
    await harness.start(spec, box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed' });
    expect((await recorded())?.rollout).toBeUndefined();
  });

  test('an older rollout of this home (same correlation marker) that the baseline missed is never taken for the new launch', async () => {
    const { box, harness, recorded } = world();
    const spec = box.spec('f1');
    box.files.set(
      `${spec.home}/sessions/2026/10/19/rollout-2026-10-19T09-00-00-older.jsonl`,
      rollout('older', spec.home),
    );
    box.files.set(`${spec.home}/sessions/2026/10/20/rollout-2026-10-20T09-00-00-damaged.jsonl`, 'x');
    await harness.start(spec, box.runner, ENV);
    expect((await recorded())?.rollout).toBeUndefined();
  });

  test('a baseline that saw everything still records position 0 (an ordinary clean start keeps the live call)', async () => {
    const { box, harness, recorded } = world();
    const spec = box.spec('f1');
    box.files.set(
      `${spec.home}/sessions/2026/10/19/rollout-2026-10-19T09-00-00-older.jsonl`,
      rollout('older', spec.home),
    );
    await harness.start(spec, box.runner, ENV);
    expect((await recorded())?.rollout).toEqual({ position: 0 });
  });
});

describe('a launch whose record could not be committed proves nothing until a later one is', () => {
  test('the write fails and so does the clear: the earlier launch’s record is NOT served for the new process', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed' });

    box.breakStateWrite();
    const resumed = await harness.resume(box.spec('f1'), box.runner, ENV, 'conv-1');

    expect(resumed.ok).toBe(true);
    expect(await recorded()).toBeUndefined();
  });

  test('a later launch that does commit makes the answer current again', async () => {
    const { box, harness, recorded } = world();
    box.breakStateWrite();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toBeUndefined();

    box.breakStateWrite(false);
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed', rollout: { position: 0 } });
  });

  test('a daemon restart does not bring the earlier launch’s record back: the failed commit is remembered on disk', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed' });
    box.breakStateWrite();
    await harness.resume(box.spec('f1'), box.runner, ENV, 'conv-1');
    expect(await recorded()).toBeUndefined();

    const restarted = (box.buildHalf().provides as { codex: CodexApi }).codex;
    expect(await restarted.recordedLaunch?.(FERRET)).toBeUndefined();
  });

  test('a daemon restart after a launch that DID commit still answers that launch', async () => {
    const { box, harness } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    const restarted = (box.buildHalf().provides as { codex: CodexApi }).codex;
    expect(await restarted.recordedLaunch?.(FERRET)).toMatchObject({ channel: 'typed', rollout: { position: 0 } });
  });
});

describe('the MCP names a launch left out belong to that launch only', () => {
  const omittedAfterRestart = async (box: ReturnType<typeof world>['box']) => {
    const [source] = (box.buildHalf().hooks['mcp.launch-names'] as () => readonly { item: McpLaunchNamesSource }[])();
    return await source?.item.omittedNames?.('codex', 'f1');
  };

  test('after a daemon restart, a committed launch answers and an earlier launch’s leftover record is unknown', async () => {
    const { box, harness } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await omittedAfterRestart(box)).toEqual(new Set());

    // The next launch can neither write its record nor clear the earlier one, which still says "nothing left out".
    box.breakStateWrite();
    expect((await harness.resume(box.spec('f1'), box.runner, ENV, 'conv-1')).ok).toBe(true);
    expect(await omittedAfterRestart(box)).toBeUndefined();
  });
});

describe('a launch whose pane is being stopped proves nothing, from the moment the stop begins', () => {
  // `FerretsService.stopHeld` kills the pane BEFORE it publishes `stopped`, so for that interval Ferrets still says
  // working or idle while the transcript's last call belongs to a process that is gone: the record must already say so.
  const stoppingRunner = (box: ReturnType<typeof world>['box'], onStop: () => Promise<void>) =>
    ({ ...box.runner, stop: onStop }) as typeof box.runner;

  test('a read taken while the pane is being killed is answered nothing', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed', launchId: expect.any(String) });
    let during: unknown = 'not read';
    await harness.stop(
      FERRET,
      '%1' as never,
      stoppingRunner(box, async () => {
        during = await recorded();
      }),
      'now',
    );
    expect(during).toBeUndefined();
  });

  test('and after the pane is dead, until Ferrets has published stopped (a read in that gap)', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    await harness.stop(FERRET, '%1' as never, box.runner, 'now');
    expect(await recorded()).toBeUndefined();
  });

  test('a stop that fails still leaves the launch unproved (nothing says the pane is alive)', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    await expect(
      harness.stop(
        FERRET,
        '%1' as never,
        stoppingRunner(box, async () => {
          throw new Error('tmux gone');
        }),
        'now',
      ),
    ).rejects.toThrow('tmux gone');
    expect(await recorded()).toBeUndefined();
  });

  test('a later launch that commits makes the answer current again', async () => {
    const { box, harness, recorded } = world();
    await harness.start(box.spec('f1'), box.runner, ENV);
    await harness.stop(FERRET, '%1' as never, box.runner, 'now');
    await harness.start(box.spec('f1'), box.runner, ENV);
    expect(await recorded()).toMatchObject({ channel: 'typed', rollout: { position: 0 } });
  });
});
