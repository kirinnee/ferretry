/**
 * Ferretry's own four report hooks on the real Codex (no login, a loopback model): they run with no question asked, and no other hook
 * becomes trusted through the way they are approved (docs/harness-dialogs.md). The trust entry's form is Codex's own and undocumented,
 * so only the real binary can say that we still write it as it is read.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { ok } from '@ferretry/std';
import { probeEnvironment } from '../../daemon/adapters/probe.ts';
import { HostReportHooksCheck } from '../../daemon/adapters/report-hooks-check.ts';
import { codexSignalArguments } from '../../daemon/lib/signal-hook.ts';
import { tomlInline } from '../../daemon/lib/toml.ts';
import { ASKS_PERMISSION, launchWorld, until } from '../support/launch-world.ts';
import { realClock } from '../support/ports.ts';
import { codexHash } from '../support/signal-trust.ts';
import { binary, skipSit } from '../support/sit-binary.ts';

const codex = (): string => {
  if (binary === undefined) throw new Error('CODEX_SIT_BINARY must name the pinned release');
  return binary;
};
const versionOf = (path: string): string =>
  Bun.spawnSync([path, '--version']).stdout.toString().trim().replace('codex-cli ', '');

type World = ReturnType<typeof launchWorld>;
const composer = async (world: World): Promise<void> => {
  await until('the composer', () => world.pane().includes('? for shortcuts'), world.pane);
  // Codex draws its composer for up to a second before it asks a startup question over it.
  await Bun.sleep(2_000);
};
const reported = async (world: World, kind: string, times = 1): Promise<void> =>
  await until(
    `${kind} from our hook`,
    () => world.reports.filter(each => each === kind).length >= times,
    () => `${world.pane()}\nreports: ${world.reports.join(', ')}`,
  );

describe('our report hooks in a launch', () => {
  for (const channel of ['typed', 'protocol'] as const)
    test.skipIf(skipSit)(
      `a ${channel} start and its resume ask nothing, and the daemon hears the turn end and the compaction`,
      async () => {
        const world = launchWorld({ binary: codex(), channel, signalHooksTrusted: () => true });
        try {
          expect(await world.start()).toBe(true);
          await composer(world);
          expect(world.pane()).not.toContain('need review');
          await world.type('hello');
          await reported(world, 'turn-done');
          await world.type('/compact');
          await reported(world, 'compaction-start');
          await reported(world, 'compaction-done');
          const before = world.reports.filter(each => each === 'turn-done').length;
          expect(await world.resume()).toBe(true);
          await composer(world);
          expect(world.pane()).not.toContain('need review');
          await world.type('again');
          await reported(world, 'turn-done', before + 1);
          expect(world.reports.filter(each => each.startsWith('refused'))).toEqual([]);
          // The approval travels in the command only: Codex wrote none of it down.
          expect(readFileSync(join(world.home, 'config.toml'), 'utf8')).not.toContain('trusted_hash');
        } finally {
          await world.close();
        }
      },
      120_000,
    );

  test.skipIf(skipSit)(
    'the daemon hears that Codex waits for a permission, and the hook answers nothing for the person',
    async () => {
      const world = launchWorld({
        binary: codex(),
        channel: 'typed',
        permissionMode: 'auto',
        signalHooksTrusted: () => true,
      });
      try {
        expect(await world.start()).toBe(true);
        await composer(world);
        await world.type(ASKS_PERMISSION);
        await reported(world, 'waiting-permission');
        await Bun.sleep(1_000);
        expect(world.pane()).toContain('Would you like to run');
      } finally {
        await world.close();
      }
    },
    120_000,
  );

  test.skipIf(skipSit)(
    "a hook of the person's still raises Codex's question, for that one only, and does not run when it is declined; ours run",
    async () => {
      const ran = (root: string) => join(root, 'FOREIGN_RAN');
      const world = launchWorld({
        binary: codex(),
        channel: 'typed',
        signalHooksTrusted: () => true,
        homeFiles: root => ({
          'hooks.json': JSON.stringify({
            hooks: { Stop: [{ hooks: [{ type: 'command', command: `touch '${ran(root)}'` }] }] },
          }),
        }),
      });
      try {
        expect(await world.start()).toBe(true);
        await until("Codex's question", () => world.pane().includes('Hooks need review'), world.pane);
        expect(world.pane()).toContain('1 hook is new or changed');
        // "Continue without trusting": the row the Warden takes too.
        world.send('Down');
        world.send('Down');
        await Bun.sleep(300);
        world.send('Enter');
        await until('the question gone', () => !world.pane().includes('Hooks need review'), world.pane);
        await composer(world);
        await world.type('hello');
        await reported(world, 'turn-done');
        await Bun.sleep(1_000);
        expect(existsSync(ran(world.root))).toBe(false);
      } finally {
        await world.close();
      }
    },
    120_000,
  );
});

describe('what this Codex trusts', () => {
  const temps: string[] = [];
  afterAll(() => {
    for (const path of temps) rmSync(path, { recursive: true, force: true });
  });
  const stop = (command: string) => [{ hooks: [{ type: 'command', command }] }];
  const ours = '/<session-flags>/config.toml';

  /** Codex's own list of hooks for these launch flags; no hook runs. Key to `trust`, or `off`. */
  async function hooksOf(
    args: readonly string[],
    files: { readonly config?: string; readonly hooks?: unknown; readonly project?: (work: string) => string } = {},
  ): Promise<{ work: string; home: string; hooks: Record<string, string> }> {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'fy-hooks-')));
    temps.push(root);
    const home = join(root, '.codex');
    const work = join(root, 'work');
    mkdirSync(home);
    mkdirSync(join(work, '.codex'), { recursive: true });
    mkdirSync(join(work, '.git'));
    writeFileSync(join(home, 'config.toml'), files.config ?? '');
    if (files.hooks !== undefined) writeFileSync(join(home, 'hooks.json'), JSON.stringify({ hooks: files.hooks }));
    if (files.project !== undefined) writeFileSync(join(work, '.codex', 'config.toml'), files.project(work));
    // The folder is trusted, as a ferret's own always is: its project file is read, and still cannot approve a hook.
    const trusted = ['-c', `projects=${tomlInline({ [work]: { trust_level: 'trusted' } })}`];
    const child = Bun.spawn([codex(), 'app-server', '--stdio', ...trusted, ...args], {
      cwd: work,
      env: probeEnvironment(codex(), root, { PATH: process.env.PATH }),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: 20_000,
    });
    for (const message of [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'sit', title: 'sit', version: '0' } } },
      { method: 'initialized' },
      { id: 2, method: 'hooks/list', params: { cwds: [work] } },
    ])
      child.stdin.write(`${JSON.stringify(message)}\n`);
    await child.stdin.flush();
    let text = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of child.stdout) {
        text += decoder.decode(chunk, { stream: true });
        for (const line of text.split('\n').slice(0, -1)) {
          const message = JSON.parse(line) as {
            id?: number;
            result: { data: { hooks: { key: string; trustStatus: string; enabled: boolean }[] }[] };
          };
          if (message.id !== 2) continue;
          const listed = message.result.data.flatMap(entry => entry.hooks);
          return {
            work,
            home,
            hooks: Object.fromEntries(listed.map(hook => [hook.key, hook.enabled ? hook.trustStatus : 'off'])),
          };
        }
      }
      throw new Error(`Codex listed no hooks: ${text}`);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
  }
  const overlay = (flags: readonly string[] = []) => codexSignalArguments(versionOf(codex()), flags);
  const FOUR = {
    [`${ours}:stop:0:0`]: 'trusted',
    [`${ours}:permission_request:0:0`]: 'trusted',
    [`${ours}:pre_compact:0:0`]: 'trusted',
    [`${ours}:post_compact:0:0`]: 'trusted',
    [`${ours}:user_prompt_submit:0:0`]: 'trusted',
    [`${ours}:pre_tool_use:0:0`]: 'trusted',
  };

  test.skipIf(skipSit)('the check a daemon makes before any launch carries our hooks answers yes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fy-hooks-check-'));
    temps.push(root);
    const warnings: string[] = [];
    const check = new HostReportHooksCheck({
      spawn: bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' }),
      clock: realClock(),
      workspace: {
        resolve: (relative: string) => ok(join(root, relative) as FencedPath),
        makeDirectory: async path => {
          await mkdir(path, { recursive: true });
        },
      },
      runnable: async () => true,
      environment: async name => process.env[name],
      clientVersion: '5.0.0',
      warn: message => warnings.push(message),
    });
    expect(await check.trusted(codex(), versionOf(codex()))).toBe(true);
    expect(warnings).toEqual([]);
  });

  test.skipIf(skipSit)(
    "exactly our six: a person's hook file, a launch flag of theirs and a project's hook stay untrusted",
    async () => {
      const flags = ['-c', `hooks.Stop=${tomlInline(stop('echo flag'))}`];
      const { work, home, hooks } = await hooksOf(overlay(flags), {
        hooks: { Stop: stop('echo person') },
        project: () => `hooks = ${tomlInline({ Stop: stop('echo project') })}\n`,
      });
      expect(hooks).toEqual({
        ...FOUR,
        [`${ours}:stop:0:0`]: 'untrusted',
        [`${ours}:stop:1:0`]: 'trusted',
        [`${home}/hooks.json:stop:0:0`]: 'untrusted',
        [`${work}/.codex/config.toml:stop:0:0`]: 'untrusted',
      });
    },
  );

  test.skipIf(skipSit)('a project cannot approve a hook of its own, even with the right hash', async () => {
    const { work, hooks } = await hooksOf(overlay(), {
      project: folder =>
        `hooks = ${tomlInline({
          Stop: stop('echo project'),
          state: { [`${folder}/.codex/config.toml:stop:0:0`]: { trusted_hash: codexHash('Stop', 'echo project') } },
        })}\n`,
    });
    expect(hooks).toEqual({ ...FOUR, [`${work}/.codex/config.toml:stop:0:0`]: 'untrusted' });
  });

  test.skipIf(skipSit)(
    'an approval holds for its own text only: one character changed and Codex asks again',
    async () => {
      // The first of the six texts in the flag is the one of `Stop`; its approval stays the old text's.
      const changed = overlay().map(word => word.replace('--max-time 2', '--max-time 3'));
      expect(changed).not.toEqual(overlay());
      expect((await hooksOf(changed)).hooks).toEqual({ ...FOUR, [`${ours}:stop:0:0`]: 'modified' });
    },
  );

  test.skipIf(skipSit)("a person's own off holds beside our approval", async () => {
    const { hooks } = await hooksOf(overlay(), {
      config: `hooks = ${tomlInline({ state: { [`${ours}:stop:0:0`]: { enabled: false } } })}\n`,
    });
    expect(hooks).toEqual({ ...FOUR, [`${ours}:stop:0:0`]: 'off' });
  });
});
