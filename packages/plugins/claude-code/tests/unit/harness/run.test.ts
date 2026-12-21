import { describe, expect, test } from 'bun:test';
import type { LaunchSpec, Runner } from '@ferretry/core-ferrets/contract';
import type { ChildEnvironment, RootHandle } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { CLAUDE_TOKEN_HANDOFF_ENV, HOME_FILES } from '../../../daemon/lib/harness/launch.ts';
import { claudeRun, claudeTokenLogin, startClaudeRun } from '../../../daemon/lib/harness/run.ts';

const spec = { ferret: 'f1', folder: '/work', home: '/home/f1', parts: [] } as unknown as LaunchSpec;
const inputs = { permissionMode: 'auto' as const, settings: new Map(), hooks: new Map(), dangerousRmWaiver: false };
const env = (...names: string[]) => ({ names }) as unknown as ChildEnvironment;
const built = (tokenLogin = false, channels = false, id = 'conv-1') =>
  claudeRun({
    spec,
    env: env(),
    binary: '/opt/bin/claude',
    inputs: { ...inputs, channels },
    tokenLogin,
    conversation: { kind: 'new', id },
  });

describe('what a runner is handed to start Claude', () => {
  test('knows a token login by the name in the environment', () => {
    expect(claudeTokenLogin(env(CLAUDE_TOKEN_HANDOFF_ENV))).toBe(true);
    expect(claudeTokenLogin(env('OTHER'))).toBe(false);
  });

  test("starts in the ferret's folder, and keeps the conversation and folder for later", () => {
    const run = built();
    expect(run.start).toMatchObject({ ferret: 'f1', cwd: '/work', harness: 'claude-code' });
    expect(run.start.execChain).toEqual(['env', 'sh', 'claude']);
    expect(run.start.sessionScrub).toBeUndefined();
    expect(run.record).toBe('{"format":1,"id":"conv-1","cwd":"/work"}\n');
    expect(run.conversationId).toBe('conv-1');
  });

  test('keeps the project folder Claude keys a resumed copy by, only when there is one', () => {
    const resumed = (project?: string) =>
      claudeRun({
        spec,
        env: env(),
        binary: '/opt/bin/claude',
        inputs,
        tokenLogin: false,
        conversation: { kind: 'resume', id: 'copy-1', ...(project === undefined ? {} : { project }) },
      }).record;
    expect(resumed('-real-app')).toBe('{"format":1,"id":"copy-1","cwd":"/work","project":"-real-app"}\n');
    expect(resumed()).toBe('{"format":1,"id":"copy-1","cwd":"/work"}\n');
  });

  test('takes the token name out of the session once the pane exists', () => {
    expect(built(true).start.sessionScrub).toEqual([CLAUDE_TOKEN_HANDOFF_ENV]);
  });

  test('refuses a conversation id that is not one plain name', () => {
    expect(() => built(false, false, '../x')).toThrow('one plain name (S45)');
  });
});

/** A home and a runner that write down the order things happened in. */
function world(options: { refuse?: boolean; confirmFails?: boolean } = {}) {
  const did: string[] = [];
  const home = {
    resolve: (name: string) => ({ ok: true, value: name }),
    writeText: async (path: string) => {
      did.push(`write ${path}`);
    },
    checkPrivateChain: async () => {
      did.push('check');
      return { ok: true };
    },
  } as unknown as RootHandle;
  const runner = {
    key: 'tmux',
    start: async () => {
      did.push('start');
      return options.refuse ? err('unavailable') : ok({ handle: '%1', startedAt: '2026-11-01T10:00:00.000Z' });
    },
    answerDevChannels: async () => {
      did.push('confirm');
      if (options.confirmFails) throw new Error('no pane');
    },
  } as unknown as Runner;
  const start = async (channels: boolean) =>
    await startClaudeRun(home, runner, 'f1' as never, built(false, channels), handle => did.push(`started ${handle}`));
  return { did, start };
}

describe('starting Claude', () => {
  test('keeps the conversation, checks the home again, then asks the runner', async () => {
    const { did, start } = world();
    const started = await start(false);
    expect(did).toEqual([`write ${HOME_FILES.conversation}`, 'check', 'start', 'started %1']);
    expect(started.ok && started.value.harnessConversation).toBe('conv-1');
  });

  test('answers the channel confirm when channels are on, and a pane that cannot be read changes nothing', async () => {
    const { did, start } = world({ confirmFails: true });
    expect((await start(true)).ok).toBe(built(false, true).channels);
    expect(did.includes('confirm')).toBe(built(false, true).channels);
  });

  test("passes on a runner's refusal, and remembers no pane", async () => {
    const { did, start } = world({ refuse: true });
    expect((await start(true)).ok).toBe(false);
    expect(did).not.toContain('started %1');
  });
});
