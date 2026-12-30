/**
 * W2-c: Codex records what a launch ran under and compares it with its settings now (`Harness.launchSettings`, RULING
 * #27 Q9; today's `FileLaunchSettingsDigest` over the login's wrapper, F-0422).
 */
import { describe, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal, type LaunchSpec, type Runner, type RunSpec } from '@ferretry/core-ferrets/contract';
import { codexLoginProvider } from '@ferretry/plugin-logins/contract';
import type { FencedPath, FerretId, KernelPorts, RootHandle, StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { state as kernelState } from '@ferretry/kernel/host';
import { ok } from '@ferretry/std';
import {
  CODEX_HOOKS,
  CODEX_LAUNCH_SETTINGS,
  CODEX_ROLLOUTS,
  CODEX_SETTINGS,
  type HarnessConfig,
} from '../../contract/index.ts';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { realClock } from './ports.ts';
import { selectEverything } from './selected.ts';

/** ONE body, registered by two tiers: `lib/launch-settings.ts` (unit ledger) and the harness adapter (integration ledger). */
export function launchSettingsCases(): void {
  const FERRET = 'f1' as FerretId;
  const HOME = '/state/codex/agent-homes/f1' as FencedPath;
  const FOLDER = '/work/project-w2c' as FencedPath;

  /** The folders the fake home holds, and what a launch removed from it (the old shell snapshots). */
  const held = new Map<string, 'directory' | 'symlink'>();
  const removed: string[] = [];
  const unlinked: string[] = [];

  const roots = (): KernelPorts['roots'] => {
    const handle = {
      name: 'agent-homes',
      resolve: (relative: string) =>
        ok((relative.startsWith('/') ? relative : relative === '' ? HOME : `${HOME}/${relative}`) as FencedPath),
      list: async () => [],
      entries: async () => [],
      stat: async () => undefined,
      lstat: async (path: string) => (held.has(path) ? { kind: held.get(path) } : undefined),
      remove: async (path: string) => {
        removed.push(path);
        held.delete(path);
      },
      unlink: async (path: string) => {
        unlinked.push(path);
        held.delete(path);
      },
      writeText: async () => undefined,
      ensurePrivateDirectory: async () => undefined,
    } as unknown as RootHandle;
    return { root: () => handle } as unknown as KernelPorts['roots'];
  };

  const spec = {
    ferret: FERRET,
    name: 'f1',
    role: 'lead',
    harness: 'codex',
    folder: FOLDER,
    home: HOME,
    instructions: [],
    parts: [],
  } as unknown as LaunchSpec;
  const runner = {
    key: 'tmux',
    start: async (_spec: RunSpec) => ok({ handle: '%1', startedAt: '2026-11-08T09:00:00.000Z' }),
    resume: async (_spec: RunSpec, _conversation: string) =>
      ok({ handle: '%1', startedAt: '2026-11-08T09:00:00.000Z' }),
    stop: async () => undefined,
  } as unknown as Runner;

  function over(
    mode: { value: HarnessConfig['permissionMode'] },
    state: StatePort,
    items: ReadonlyMap<string, unknown> = new Map(),
    hooks: ReadonlyMap<string, unknown> = new Map(),
    selected: typeof selectEverything | undefined = undefined,
    extra: Partial<Parameters<typeof codexHarness>[0]> = {},
  ) {
    return codexHarness({
      ...extra,
      // Default: everything the collection holds, selected in its insertion order (the profile's order, here).
      selected: selected ?? (async () => ({ ...(await selectEverything()), hooks: new Set([...hooks.keys()]) })),
      kernel: {
        roots: roots(),
        state,
        log: { info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined } as never,
        clock: realClock(),
        redaction: { read: async fn => await fn({ text: (s: string) => s } as never) },
        config: {
          collection: (definition: unknown) =>
            definition === CODEX_SETTINGS ? items : definition === CODEX_HOOKS ? hooks : new Map(),
        } as never,
      },
      permissionMode: () => mode.value,
      locate: async () => ({
        outcome: 'located',
        path: '/opt/bin/codex',
        rule: 'inherited environment',
        declaredBy: 'PATH',
      }),
      probe: { version: async () => ({ state: 'ok', version: '0.145.0' }), startup: async () => ({ ok: true }) },
      update: {
        view: async () => {
          throw new Error('not used');
        },
        start: async () => {
          throw new Error('not used');
        },
        settled: async () => undefined,
      },
    });
  }

  const fresh = () => {
    const folder = new MemoryStateFolder();
    return { folder, state: folder.port([CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS]) };
  };

  /**
   * The REAL kernel state port (the subsystem damage policy is the kernel's, not `MemoryStateFolder`'s) over an
   * in-memory disk, holding one healthy record (`f2`) and one record of the named kind of bad (`f1`).
   */
  const damagedShapes = {
    'wrong schema': '{"format":1,"sections":{}}\n',
    'not JSON': 'not json at all',
    'a link (the disk refuses to read it)': undefined,
  } as const;

  async function realPortWithBadRecord(shape: keyof typeof damagedShapes, healthy: string) {
    const memory = kernelState.createMemoryHostFs();
    const base = '/fy/state/codex/launch-settings';
    const link = `${base}/f1.json`;
    await memory.writeAtomic(`${base}/f2.json`, healthy, 0o600);
    await memory.writeAtomic(link, damagedShapes[shape] ?? '{}', 0o600);
    const fs = {
      ...memory,
      readText: async (path: string) => {
        if (shape.startsWith('a link') && path === link) throw new Error('ELOOP: a link is never followed');
        return await memory.readText(path);
      },
      readBytes: async (path: string) => {
        if (shape.startsWith('a link') && path === link) throw new Error('ELOOP: a link is never followed');
        return await memory.readBytes(path);
      },
    };
    const opening = await kernelState.openPluginState({
      home: '/fy',
      pluginId: 'codex',
      files: [CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS],
      fs,
    });
    const changed: unknown[] = [];
    const port = kernelState.createStatePort({
      home: '/fy',
      pluginId: 'codex',
      files: [CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS],
      fs,
      initialDamage: opening.damaged,
      initialNarrowed: opening.narrowed,
      changed: damage => changed.push(damage),
    });
    return { opening, port, changed, memory };
  }

  const HEALTHY_RECORD = `${JSON.stringify({
    format: 1,
    sections: {
      'permission-mode': 'a'.repeat(64),
      'fixed-layer': 'b'.repeat(64),
      settings: 'c'.repeat(64),
      hooks: 'd'.repeat(64),
    },
  })}\n`;

  describe('F-0422 one bad launch-settings record is that ferret’s nothing-to-say, never the whole plugin’s damage', () => {
    for (const shape of Object.keys(damagedShapes) as (keyof typeof damagedShapes)[]) {
      test(`F-0422 ${shape}: the plugin stays healthy at boot and on a read, the answer is unknown, and another ferret is unaffected`, async () => {
        const { opening, port, changed } = await realPortWithBadRecord(shape, HEALTHY_RECORD);
        expect(CODEX_LAUNCH_SETTINGS.onDamaged).not.toBe('subsystem');
        expect(opening.damaged).toEqual([]);

        const harness = over({ value: 'auto' }, port);
        const bad = await harness.launchSettings?.(FERRET);
        const good = await harness.launchSettings?.('f2' as FerretId);

        expect(bad).toEqual({ kind: 'unknown' });
        expect(port.damaged()).toEqual([]);
        expect(changed).toEqual([]);
        // The neighbour's record still reads: it is another ferret's, and answers a comparison.
        expect(good?.kind).not.toBe('unknown');
      });

      test(`F-0422 ${shape}: the ferret's next launch still starts and clears the bad record, with the plugin healthy throughout`, async () => {
        const { port, changed, memory } = await realPortWithBadRecord(shape, HEALTHY_RECORD);
        const harness = over({ value: 'auto' }, port);

        const started = await harness.start(spec, runner, {} as never);

        expect(started.ok).toBe(true);
        expect(port.damaged()).toEqual([]);
        expect(changed).toEqual([]);
        // BG-045: the bad record is removed AND this launch is recorded afresh (not left empty until the next launch).
        const rewritten = await memory.readText('/fy/state/codex/launch-settings/f1.json');
        expect(JSON.parse(rewritten ?? 'null')).toMatchObject({ format: 1 });
        expect(rewritten).not.toBe(damagedShapes[shape]);
      });
    }

    test('a start and a resume name the programs the pane execs through, ending in the located binary', async () => {
      // Arrange
      const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
      const harness = over({ value: 'auto' }, port);
      const seen: Array<readonly string[] | undefined> = [];
      const capturing = {
        ...runner,
        start: async (run: RunSpec) => (seen.push(run.execChain), await runner.start(run)),
        resume: async (run: RunSpec, id: string) => (seen.push(run.execChain), await runner.resume(run, id)),
      } as unknown as Runner;

      // Act
      await harness.start(spec, capturing, {} as never);
      await harness.resume(spec, capturing, {} as never, 'conv-1');

      // Assert — `env`, the interpreters an installed script runs on, then the binary the launch located.
      expect(seen).toHaveLength(2);
      for (const chain of seen) {
        expect(chain?.slice(0, 4)).toEqual(['env', 'bash', 'sh', 'node']);
        expect(chain?.at(-1)).toBe('codex');
      }
    });

    describe('a login with its own provider and key (made up here), the way the app makes it', () => {
      const template = (more: Record<string, unknown> = {}) =>
        ({
          kind: 'templates',
          id: 'deep',
          harness: 'codex',
          env: { PROVIDER_API_KEY: '${secret:DEEP_KEY}' },
          codexProvider: {
            id: 'deep',
            name: 'Deep',
            baseUrl: 'https://llm.example.test/v1',
            keyVariable: 'PROVIDER_API_KEY',
            model: 'deep-model',
          },
          ...more,
        }) as never;
      const run = async (
        provider: ReturnType<typeof codexLoginProvider> | 'throws',
        items: ReadonlyMap<string, unknown> = new Map(),
        withSpec: Partial<LaunchSpec> = {},
      ) => {
        const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
        const harness = over({ value: 'auto' }, port, items, new Map(), undefined, {
          loginProvider: async () => {
            if (provider === 'throws') throw new Error('logins is off');
            return provider;
          },
        });
        const commands: (readonly string[])[] = [];
        const capturing = {
          ...runner,
          start: async (run: RunSpec) => (commands.push(run.command), await runner.start(run)),
          resume: async (run: RunSpec, id: string) => (commands.push(run.command), await runner.resume(run, id)),
        } as unknown as Runner;
        const keyed = { ...spec, login: 'deep', ...withSpec } as LaunchSpec;
        return { harness, commands, capturing, keyed, port };
      };
      const MODEL = 'model="deep-model"';

      test('a start AND a resume get the provider’s flags once, ahead of the profile’s flags, with its model when none is chosen; the key is only named', async () => {
        const { harness, commands, capturing, keyed } = await run(
          codexLoginProvider(template()),
          new Map([['guard', { settings: {}, flags: ['--search'] }]]),
        );
        await harness.start(keyed, capturing, {} as never);
        await harness.resume(keyed, capturing, {} as never, 'conv-1');
        expect(commands).toHaveLength(2);
        for (const command of commands) {
          expect(command.filter(word => word === 'model_provider="deep"')).toHaveLength(1);
          expect(command.indexOf('--search')).toBeGreaterThan(command.indexOf('model_provider="deep"'));
          expect(command).toContain(MODEL);
          expect(command).toContain('model_providers.deep.env_key="PROVIDER_API_KEY"');
          expect(command.join(' ')).not.toContain('DEEP_KEY');
        }
      });

      test('the model the launch names wins over the provider’s, and the profile’s own provider or model wins over ours', async () => {
        const chosen = await run(codexLoginProvider(template()), new Map(), { model: 'chosen' } as never);
        await chosen.harness.start(chosen.keyed, chosen.capturing, {} as never);
        expect(chosen.commands[0]).toContain('model_provider="deep"');
        expect(chosen.commands[0]).not.toContain(MODEL);

        const ownProvider = await run(
          codexLoginProvider(template()),
          new Map([['mine', { settings: { model_provider: 'mine' } }]]),
        );
        await ownProvider.harness.start(ownProvider.keyed, ownProvider.capturing, {} as never);
        expect(ownProvider.commands[0]?.some(word => word.includes('model_providers.deep'))).toBe(false);
        expect(ownProvider.commands[0]).not.toContain('model_provider="deep"');

        const ownModel = await run(
          codexLoginProvider(template()),
          new Map([['mine', { settings: { model: 'mine' } }]]),
        );
        await ownModel.harness.start(ownModel.keyed, ownModel.capturing, {} as never);
        expect(ownModel.commands[0]).toContain('model_provider="deep"');
        expect(ownModel.commands[0]).not.toContain(MODEL);
      });

      test('a base URL with a {VARIABLE} not set refuses the launch in the provider’s own words, with nothing started', async () => {
        const broken = codexLoginProvider(
          template({ env: {}, codexProvider: { id: 'az', name: 'Az', baseUrl: 'https://{RESOURCE}.example.test/v1' } }),
        );
        const { harness, commands, capturing, keyed } = await run(broken);
        for (const act of [
          () => harness.start(keyed, capturing, {} as never),
          () => harness.resume(keyed, capturing, {} as never, 'conv-1'),
        ]) {
          const refused = await act().then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(refused).toBeInstanceOf(LaunchRefusal);
          expect((refused as Error).message).toContain('needs RESOURCE set to a plain host name');
          expect((refused as Error).message).not.toContain('signed in');
        }
        expect(commands).toEqual([]);
      });

      test('no provider, a read that fails, or no login: the argv is the one a plain login has, byte for byte', async () => {
        const baseline = await run(undefined);
        await baseline.harness.start(baseline.keyed, baseline.capturing, {} as never);
        const failing = await run('throws');
        await failing.harness.start(failing.keyed, failing.capturing, {} as never);
        const withheld = await run(
          codexLoginProvider({ kind: 'withheld', id: 'deep', harness: 'codex', variables: ['PROVIDER_API_KEY'] }),
        );
        await withheld.harness.start(withheld.keyed, withheld.capturing, {} as never);
        expect(failing.commands[0]).toEqual(baseline.commands[0] as readonly string[]);
        expect(withheld.commands[0]).toEqual(baseline.commands[0] as readonly string[]);
        // WHAT HAPPENS TODAY for a login whose file waits for a yes or is broken: Logins publishes a WITHHELD template (no variable names a
        // key), so no keep-out flag is made while the launcher still carries the key. Said under "Left" in docs/secrets.md.
        expect(withheld.commands[0]?.some(word => word.includes('shell_environment_policy'))).toBe(false);
        expect(baseline.commands[0]?.some(word => word.includes('model_provider'))).toBe(false);
      });

      test('a start AND a resume of a keyed login keep the key out: one set flag, LAST in the argv, after the profile’s flags; the key value is never in it', async () => {
        const { harness, commands, capturing, keyed } = await run(
          codexLoginProvider(template()),
          new Map([['guard', { settings: {}, flags: ['--search', '-c', 'shell_environment_policy.set.PATH="/x"'] }]]),
        );
        await harness.start(keyed, capturing, {} as never);
        await harness.resume(keyed, capturing, {} as never, 'conv-1');
        for (const command of commands) {
          expect(command.slice(-2)).toEqual(['-c', 'shell_environment_policy.set.PROVIDER_API_KEY=""']);
          expect(command.join(' ')).not.toContain('DEEP_KEY');
        }
      });

      test('the profile’s own provider still gets the keep-out flag: its own settings do not carry the login’s key out of the snapshot', async () => {
        const own = await run(
          codexLoginProvider(template()),
          new Map([['mine', { settings: { model_provider: 'mine' } }]]),
        );
        await own.harness.start(own.keyed, own.capturing, {} as never);
        expect(own.commands[0]?.slice(-2)).toEqual(['-c', 'shell_environment_policy.set.PROVIDER_API_KEY=""']);
      });

      test('the old shell snapshots go at EVERY launch: a keyed login, a plain one, and a ferret moved to a sign-in; nothing is asked when there are none', async () => {
        const folder = `${HOME}/shell_snapshots`;
        for (const provider of [codexLoginProvider(template()), undefined] as const) {
          held.clear();
          removed.length = 0;
          held.set(folder, 'directory');
          const fresh = await run(provider);
          await fresh.harness.start(fresh.keyed, fresh.capturing, {} as never);
          await fresh.harness.resume(fresh.keyed, fresh.capturing, {} as never, 'conv-1');
          expect(removed).toEqual([folder]);
        }
        // A LINK at that name goes ALONE: unlink never follows it, so what it points at stays (and an outside target is still removable).
        held.clear();
        removed.length = 0;
        held.set(folder, 'symlink');
        const linked = await run(codexLoginProvider(template()));
        await linked.harness.start(linked.keyed, linked.capturing, {} as never);
        expect(unlinked).toEqual([folder]);
        expect(removed).toEqual([]);
        removed.length = 0;
        unlinked.length = 0;
        const none = await run(undefined);
        await none.harness.start(none.keyed, none.capturing, {} as never);
        expect(removed).toEqual([]);
        expect(unlinked).toEqual([]);
      });

      test('after the update a RUNNING keyed ferret is not restarted by itself: it reads as "a restart applies the change", and nothing is launched', async () => {
        // The record an OLDER build wrote: the provider's flags, no keep-out flag.
        const real = codexLoginProvider(template());
        if (real?.kind !== 'provider') throw new Error('the test login must build');
        const older = await run({ ...real, keyVariables: [] }, new Map(), { runtime: 'rt' } as never);
        await older.harness.start(older.keyed, older.capturing, {} as never);
        expect(await older.harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
        const launches = older.commands.length;
        // The same record read by THIS build: the settings section drifts. Reading starts, stops and resumes nothing.
        const newer = over({ value: 'auto' }, older.port, new Map(), new Map(), undefined, {
          loginProvider: async () => real,
        });
        expect(await newer.launchSettings?.(FERRET)).toEqual({ kind: 'drifted', sections: ['settings'] });
        expect(older.commands).toHaveLength(launches);
      });

      test('the login is read ONCE per launch: the argv and the record are made from the same answer', async () => {
        let reads = 0;
        const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
        const harness = over({ value: 'auto' }, port, new Map(), new Map(), undefined, {
          loginProvider: async () => (reads++, codexLoginProvider(template())),
        });
        const commands: (readonly string[])[] = [];
        const capturing = {
          ...runner,
          start: async (run: RunSpec) => (commands.push(run.command), await runner.start(run)),
        } as unknown as Runner;
        await harness.start({ ...spec, login: 'deep' } as LaunchSpec, capturing, {} as never);
        expect(reads).toBe(1);
        expect(commands).toHaveLength(1);
      });

      test('the launch record: a provider is part of what it ran under, a changed one reads as a relaunch, none changes nothing', async () => {
        const first = await run(codexLoginProvider(template()), new Map(), { runtime: 'rt' } as never);
        await first.harness.start(first.keyed, first.capturing, {} as never);
        expect(await first.harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

        // The same record read by a harness whose login now has ANOTHER provider id: the settings section drifts.
        const moved = over({ value: 'auto' }, first.port, new Map(), new Map(), undefined, {
          loginProvider: async () => codexLoginProvider(template({ codexProvider: { id: 'other' } })),
        });
        expect(await moved.launchSettings?.(FERRET)).toEqual({ kind: 'drifted', sections: ['settings'] });

        // A login without a provider records and reads exactly as before: current, no section touched.
        const plain = await run(undefined, new Map(), { runtime: 'rt' } as never);
        await plain.harness.start(plain.keyed, plain.capturing, {} as never);
        expect(await plain.harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
      });

      test('a ferret on a login of its own is compared on that login, not on its runtime’s', async () => {
        const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
        const items = new Map([['work', { settings: { openai_base_url: 'https://gateway.example' } }]]);
        const asked: unknown[] = [];
        let known = true;
        const harness = over({ value: 'auto' }, port, items, new Map(), undefined, {
          loginStanding: async who => (
            asked.push(who), { place: who.login === 'own' ? ('signed-in' as const) : ('open' as const) }
          ),
          loginProvider: async login => (login === 'own' ? codexLoginProvider(template()) : undefined),
          loginOf: async () => (known ? { login: 'own' } : undefined),
        });
        for (const runtime of ['rt', undefined]) {
          asked.length = 0;
          await harness.start({ ...spec, runtime, login: 'own' } as unknown as LaunchSpec, runner, {} as never);
          expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
          expect(new Set(asked.map(who => JSON.stringify(who)))).toEqual(
            new Set([JSON.stringify({ login: 'own', runtime })]),
          );
          // Ferrets knows the login: the record keeps the form it always had, so a build from before reads it too.
          const record = await port.read(CODEX_LAUNCH_SETTINGS, FERRET);
          expect(record.ok && Object.keys(record.value ?? {})).not.toContain('login');
        }
        // Nobody says which login it is on: unknown, never "changed".
        known = false;
        expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'unknown' });
      });

      test('nothing is started where nobody can tell what the login is and an address waits on it; without one it starts', async () => {
        const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
        const at = (settings: object) =>
          over({ value: 'auto' }, port, new Map([['work', { settings }]]) as never, new Map(), undefined, {
            loginStanding: async () => ({ place: 'unclear' as const, login: 'own' }),
          });
        const own = { ...spec, runtime: 'rt', login: 'own' } as unknown as LaunchSpec;
        await expect(
          at({ openai_base_url: 'https://gateway.example' }).start(own, runner, {} as never),
        ).rejects.toThrow('Ferretry cannot tell what login "own" is signed in with');
        const plain = at({ model: 'one' });
        await plain.start(own, runner, {} as never);
        expect(await plain.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
      });

      test('a launch with no runtime records no provider, so a later look has nothing to disagree with (never "relaunch needed" for ever)', async () => {
        const { port } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
        // Logins can only be asked by a runtime for a launch that names no login: with none, the answer is none, as in production.
        const harness = over({ value: 'auto' }, port, new Map(), new Map(), undefined, {
          loginProvider: async (_login, runtime) =>
            runtime === undefined ? undefined : codexLoginProvider(template()),
        });
        const bare = { ...spec, runtime: undefined, login: undefined } as unknown as LaunchSpec;
        await harness.start(bare, runner, {} as never);
        expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
      });
    });

    test('F-0422 a record written before the hooks section reads fine: no damage, its other sections still drift, hooks are unknown', async () => {
      // Arrange: a launch recorded by the real port, then rewritten the way an older build wrote it (no hooks section).
      const { port, changed, memory } = await realPortWithBadRecord('not JSON', HEALTHY_RECORD);
      const items = new Map<string, unknown>([['guard', { settings: { model: 'one' } }]]);
      const hooks = new Map<string, unknown>([['notify', { hooks: { Stop: [] } }]]);
      const harness = over({ value: 'auto' }, port, items, hooks);
      await harness.start(spec, runner, {} as never);
      const path = '/fy/state/codex/launch-settings/f1.json';
      const written = JSON.parse((await memory.readText(path)) ?? 'null');
      delete written.sections.hooks;
      await memory.writeAtomic(path, `${JSON.stringify(written)}\n`, 0o600);

      // Boot reads it without a warning, and a read is not damage.
      const reopened = await kernelState.openPluginState({
        home: '/fy',
        pluginId: 'codex',
        files: [CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS],
        fs: memory,
      });
      expect(reopened.damaged).toEqual([]);
      expect(reopened.narrowed).toEqual([]);

      // Hooks are unknown (even when they differ now); the other sections compare as before.
      hooks.set('notify', { hooks: { Stop: [{ hooks: [] }] } });
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
      items.set('guard', { settings: { model: 'two' } });
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'drifted', sections: ['settings'] });
      expect(port.damaged()).toEqual([]);
      expect(changed).toEqual([]);

      // The next resume writes the hooks section, and the comparison then covers it.
      await harness.resume(spec, runner, {} as never, 'thread-1');
      expect(JSON.parse((await memory.readText(path)) ?? 'null').sections.hooks).toMatch(/^[0-9a-f]{64}$/u);
      hooks.set('notify', { hooks: { Stop: [] } });
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'drifted', sections: ['hooks'] });
    });

    test('BG-045 F-0422 a REAL symlink at the record: a read is unknown, the launch removes the link and never follows it, and records afresh so the answer is current at once', async () => {
      // Arrange: a real tmp dir, the record a symlink to a file outside the plugin's state holding a fake secret.
      const dir = await mkdtemp(join(tmpdir(), 'codex-launch-link-'));
      try {
        const home = join(dir, 'home');
        const base = join(home, 'state/codex/launch-settings');
        await mkdir(base, { recursive: true, mode: 0o700 });
        const target = join(dir, 'outside-target.json');
        await writeFile(target, 'FAKE-SECRET-FIXTURE');
        await symlink(target, join(base, 'f1.json'));
        const fs = kernelState.createNodeHostFs();
        const options = {
          home,
          pluginId: 'codex',
          files: [CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS],
          fs,
          clock: { now: () => 0 as never },
        };
        const opening = await kernelState.openPluginState(options);
        const changed: unknown[] = [];
        const port = kernelState.createStatePort({
          ...options,
          initialDamage: opening.damaged,
          initialNarrowed: opening.narrowed,
          changed: damage => changed.push(damage),
        });
        const harness = over({ value: 'auto' }, port);

        // Act
        const before = await harness.launchSettings?.(FERRET);
        const started = await harness.start(spec, runner, {} as never);
        const after = await harness.launchSettings?.(FERRET);

        // Assert
        expect(before).toEqual({ kind: 'unknown' });
        expect(started.ok).toBe(true);
        expect((await lstat(join(base, 'f1.json'))).isSymbolicLink()).toBe(false);
        expect(await readFile(target, 'utf8')).toBe('FAKE-SECRET-FIXTURE');
        expect(after?.kind).not.toBe('unknown');
        expect(port.damaged()).toEqual([]);
        expect(changed).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('F-0422 Codex records what a launch ran under', () => {
    test('F-0422 a start records four values-free fingerprints in state/codex/launch-settings/<ferret>.json and is current', async () => {
      const { folder, state } = fresh();
      const harness = over({ value: 'auto' }, state);

      expect((await harness.start(spec, runner, {} as never)).ok).toBe(true);
      const raw = folder.raw(CODEX_LAUNCH_SETTINGS, FERRET) ?? '';
      const record = JSON.parse(raw) as { format: number; sections: Record<string, string> };

      expect(record.format).toBe(1);
      expect(Object.keys(record.sections).toSorted()).toEqual(['fixed-layer', 'hooks', 'permission-mode', 'settings']);
      for (const digest of Object.values(record.sections)) expect(digest).toMatch(/^[0-9a-f]{64}$/u);
      for (const value of [FOLDER, HOME, 'auto', 'on-request', 'workspace-write']) expect(raw).not.toContain(value);
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('a start also records WHERE Codex keeps its databases as a word (never a path), and a record without it is still current', async () => {
      const { folder, state } = fresh();
      const harness = over({ value: 'auto' }, state);

      expect((await harness.start(spec, runner, {} as never)).ok).toBe(true);
      const raw = folder.raw(CODEX_LAUNCH_SETTINGS, FERRET) ?? '';
      const record = JSON.parse(raw) as { sqlite?: string; sections: Record<string, string> };

      // No pool in this world: Codex keeps them in the ferret's own home.
      expect(record.sqlite).toBe('own');
      const { sqlite: _older, ...before } = record;
      folder.plant(CODEX_LAUNCH_SETTINGS, JSON.stringify(before), FERRET);
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 a launch reads the permission mode once, so the argv and the record describe the same setting', async () => {
      const { state } = fresh();
      let reads = 0;
      const flipping = {
        get value(): HarnessConfig['permissionMode'] {
          reads += 1;
          return reads === 1 ? 'auto' : 'skip';
        },
      };
      const harness = over(flipping, state);

      expect((await harness.start(spec, runner, {} as never)).ok).toBe(true);
      expect(reads).toBe(1);
      // The one read was 'auto'; the next read (the comparison) is 'skip', so the record shows that mode as the launched one.
      expect(await harness.launchSettings?.(FERRET)).toEqual({
        kind: 'drifted',
        sections: ['permission-mode', 'fixed-layer'],
      });
    });

    test('F-0422 a permission mode changed since the launch names its sections, and a resume records afresh', async () => {
      const { state } = fresh();
      const mode = { value: 'auto' as HarnessConfig['permissionMode'] };
      const harness = over(mode, state);
      await harness.start(spec, runner, {} as never);

      mode.value = 'skip';
      const drifted = await harness.launchSettings?.(FERRET);
      await harness.resume(spec, runner, {} as never, 'thread-1');
      const after = await harness.launchSettings?.(FERRET);

      expect(drifted).toEqual({ kind: 'drifted', sections: ['permission-mode', 'fixed-layer'] });
      expect(after).toEqual({ kind: 'current' });
    });

    test('F-0422 no record, a damaged one, one too large to be a record, or an id that is not a plain name is unknown', async () => {
      const { folder, state } = fresh();
      const reads: string[] = [];
      const counted: StatePort = {
        ...state,
        read: async (file, name) => (reads.push(name ?? ''), await state.read(file, name)),
        version: async (file, name) => (reads.push(`version:${name ?? ''}`), await state.version(file, name)),
      };
      const harness = over({ value: 'auto' }, counted);

      const never = await harness.launchSettings?.(FERRET);
      folder.plant(CODEX_LAUNCH_SETTINGS, '{"format":1,"sections":{"permission-mode":"auto"}}', FERRET);
      const damaged = await harness.launchSettings?.(FERRET);
      folder.plant(CODEX_LAUNCH_SETTINGS, `{"format":1,"pad":"${'x'.repeat(8 * 1024)}"}`, FERRET);
      const before = reads.length;
      const oversized = await harness.launchSettings?.(FERRET);
      const crooked = await harness.launchSettings?.('../f2' as FerretId);

      for (const answer of [never, damaged, oversized, crooked]) expect(answer).toEqual({ kind: 'unknown' });
      // Bounded: the oversized record is sized by one lstat and never read; a crooked id never reaches the state port.
      expect(reads.slice(before)).toEqual([`version:${FERRET}`]);
    });

    test('F-0422 a state port that faults while reading is unknown, and what it threw is dropped unread', async () => {
      const { state } = fresh();
      const harness = over(
        { value: 'auto' },
        {
          ...state,
          version: async () => {
            throw new Error(`EIO at ${HOME}`);
          },
        },
      );

      const answer = await harness.launchSettings?.(FERRET);

      expect(answer).toEqual({ kind: 'unknown' });
      expect(JSON.stringify(answer)).not.toContain(HOME);
    });

    test('F-0422 a record that cannot be written never fails the launch, and an older launch’s record is not left to answer', async () => {
      const { folder, state } = fresh();
      const mode = { value: 'auto' as HarnessConfig['permissionMode'] };
      const harness = over(mode, state);
      await harness.start(spec, runner, {} as never);
      mode.value = 'skip';
      const failing = over(mode, {
        ...state,
        write: async (file, value, name) => {
          if (file === CODEX_LAUNCH_SETTINGS) throw new Error(`disk full at ${HOME}`);
          await state.write(file, value, name);
        },
      });

      const started = await failing.start(spec, runner, {} as never);

      expect(started.ok).toBe(true);
      expect(folder.raw(CODEX_LAUNCH_SETTINGS, FERRET)).toBeUndefined();
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'unknown' });
    });
  });

  describe('F-0422 a changed Codex hooks item says relaunch needed (the hooks section)', () => {
    const notify = (command: string) => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
    const drifted = { kind: 'drifted', sections: ['hooks'] } as const;

    test('F-0422 hooks unchanged since the launch is current, and none selected is current too', async () => {
      const { state } = fresh();
      const hooks = new Map<string, unknown>([['notify', notify('one')]]);
      const harness = over({ value: 'auto' }, state, new Map(), hooks);
      await harness.start(spec, runner, {} as never);
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

      const bare = fresh();
      const none = over({ value: 'auto' }, bare.state);
      await none.start(spec, runner, {} as never);
      expect(await none.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 a hooks item changed, added or removed since the launch drifts in the hooks section only', async () => {
      const { state } = fresh();
      const hooks = new Map<string, unknown>([['notify', notify('one')]]);
      const harness = over({ value: 'auto' }, state, new Map(), hooks);
      await harness.start(spec, runner, {} as never);

      hooks.set('notify', notify('two'));
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      hooks.set('notify', notify('one'));
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

      hooks.set('extra', notify('x'));
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      hooks.delete('extra');
      hooks.delete('notify');
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);
    });

    test('F-0422 selecting the same hooks items in another layer order drifts in the hooks section only', async () => {
      const { state } = fresh();
      const hooks = new Map<string, unknown>([
        ['first', notify('one')],
        ['second', notify('two')],
      ]);
      let order = ['first', 'second'];
      const selected = async () => ({ ...(await selectEverything()), hooks: new Set(order) });
      const harness = over({ value: 'auto' }, state, new Map(), hooks, selected);
      await harness.start(spec, runner, {} as never);
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

      order = ['second', 'first'];
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      order = ['first', 'second'];
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 a hooks item the runtime’s profile does not select is not a launch setting', async () => {
      const { state } = fresh();
      const hooks = new Map<string, unknown>([['notify', notify('one')]]);
      const selectNone = async () => ({ settings: new Set<string>(), hooks: new Set<string>() });
      const harness = over({ value: 'auto' }, state, new Map(), hooks, selectNone);
      await harness.start(spec, runner, {} as never);

      hooks.set('notify', notify('two'));

      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 the record keeps no hook command, and a resume records the hooks afresh', async () => {
      const { folder, state } = fresh();
      const hooks = new Map<string, unknown>([['notify', notify('secret-looking-command')]]);
      const harness = over({ value: 'auto' }, state, new Map(), hooks);
      await harness.start(spec, runner, {} as never);
      expect(folder.raw(CODEX_LAUNCH_SETTINGS, FERRET) ?? '').not.toContain('secret-looking-command');

      hooks.set('notify', notify('two'));
      await harness.resume(spec, runner, {} as never, 'thread-1');

      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });
  });

  describe('F-0422 a changed Codex settings item says relaunch needed, as Claude Code’s does', () => {
    const guard = (value: string) => ({
      settings: { shell_environment_policy: { set: { GUARD: value } } },
    });

    test('F-0422 settings unchanged since the launch is current', async () => {
      const { state } = fresh();
      const items = new Map<string, unknown>([['guard', guard('one')]]);
      const harness = over({ value: 'auto' }, state, items);
      await harness.start(spec, runner, {} as never);

      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 an item changed, added or removed since the launch drifts in the settings section only', async () => {
      const { state } = fresh();
      const items = new Map<string, unknown>([['guard', guard('one')]]);
      const harness = over({ value: 'auto' }, state, items);
      await harness.start(spec, runner, {} as never);
      const drifted = { kind: 'drifted', sections: ['settings'] } as const;

      items.set('guard', guard('two'));
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      items.set('guard', guard('one'));
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });

      items.set('extra', { settings: { model: 'other' } });
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      items.delete('extra');
      items.delete('guard');
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);
    });

    test('F-0422 a launch flag gained, changed or lost since the launch drifts in the settings section only', async () => {
      const { state } = fresh();
      const items = new Map<string, unknown>([['guard', guard('one')]]);
      const harness = over({ value: 'auto' }, state, items);
      await harness.start(spec, runner, {} as never);
      const drifted = { kind: 'drifted', sections: ['settings'] } as const;

      items.set('guard', { ...guard('one'), flags: ['--search'] });
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      items.set('guard', { ...guard('one'), flags: ['--verbose'] });
      expect(await harness.launchSettings?.(FERRET)).toEqual(drifted);

      // No flags (absent or empty) is the digest a record taken before flags existed holds.
      items.set('guard', { ...guard('one'), flags: [] });
      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });

    test('F-0422 the record keeps no settings value, and a resume records the settings afresh', async () => {
      const { folder, state } = fresh();
      const items = new Map<string, unknown>([['guard', guard('secret-looking-value')]]);
      const harness = over({ value: 'auto' }, state, items);
      await harness.start(spec, runner, {} as never);
      expect(folder.raw(CODEX_LAUNCH_SETTINGS, FERRET) ?? '').not.toContain('secret-looking-value');

      items.set('guard', guard('two'));
      await harness.resume(spec, runner, {} as never, 'thread-1');

      expect(await harness.launchSettings?.(FERRET)).toEqual({ kind: 'current' });
    });
  });
}
