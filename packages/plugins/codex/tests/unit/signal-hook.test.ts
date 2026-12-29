import { describe, expect, test } from 'bun:test';
import { FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import {
  CODEX_SIGNAL_HOOKS,
  codexSignalArguments,
  codexSignalCheckArguments,
  codexSignalCommand,
  codexSignalHooksTrusted,
} from '../../daemon/lib/signal-hook.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { tomlInline } from '../../daemon/lib/toml.ts';
import { OUR_HOOKS, ourTrust } from '../support/signal-trust.ts';

describe('Codex native Warden readings', () => {
  test('installs no SessionStart hook at all, so nothing is printed into a Codex conversation after /clear (declared gap)', () => {
    expect(Object.keys(CODEX_SIGNAL_HOOKS)).not.toContain('SessionStart');
    // State reports remain silent. The two task hooks can add context or refuse a hand-over.
    for (const groups of [
      CODEX_SIGNAL_HOOKS.Stop,
      CODEX_SIGNAL_HOOKS.PermissionRequest,
      CODEX_SIGNAL_HOOKS.PreCompact,
      CODEX_SIGNAL_HOOKS.PostCompact,
    ])
      for (const group of groups) for (const hook of group.hooks) expect(hook.command).toContain('--output /dev/null');
  });

  test('maps native events to the shared readings without inventing idle notifications', () => {
    // Arrange
    const expected = {
      Stop: 'turn-done',
      PermissionRequest: 'waiting-permission',
      PreCompact: 'compaction-start',
      PostCompact: 'compaction-done',
    } as const;
    // Act / Assert
    expect(Object.keys(CODEX_SIGNAL_HOOKS)).toEqual([...Object.keys(expected), 'UserPromptSubmit', 'PreToolUse']);
    expect(CODEX_SIGNAL_HOOKS.PreToolUse[0].matcher).toBe('Bash');
    for (const event of Object.keys(expected) as (keyof typeof expected)[]) {
      const subject = CODEX_SIGNAL_HOOKS[event];
      expect(subject).toEqual([{ hooks: [{ type: 'command', command: codexSignalCommand(expected[event]) }] }]);
      expect(FerretSignalRequestSchema.parse({ kind: expected[event] })).toEqual({ kind: expected[event] });
    }
  });

  test('round trips all command text through the actual TOML launch override', () => {
    // Arrange / Act
    const actual = codexSignalArguments('0.170.0');
    // Assert
    expect(actual[0]).toBe('-c');
    expect(Bun.TOML.parse(actual[1] ?? '')).toEqual({ hooks: OUR_HOOKS });
    expect(actual.join(' ')).not.toContain('hooks.json');
    expect(actual.join(' ')).not.toContain('bypass');
    expect(actual.join(' ')).not.toContain('enabled');
    expect(actual.join(' ')).not.toContain('features.hooks');
  });

  test('omits optional hooks for older, prerelease, unreadable and malformed versions', () => {
    for (const version of [undefined, '', 'garbage', '0.145.0', '0.169.9', '0.170.0-alpha.1']) {
      expect(codexSignalArguments(version)).toEqual([]);
    }
    for (const version of ['0.170.0', '0.170.1', '0.174.0', '1.0.0']) {
      expect(codexSignalArguments(version)).toEqual(codexSignalArguments('0.170.0'));
    }
  });

  const own = { matcher: 'unchanged', hooks: [{ type: 'command', command: 'printf owner', timeout: 19 }] };
  const overlay = (flags: readonly string[]) => {
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      settingsFlags: flags,
      harnessFlags: codexSignalArguments('0.170.0', flags),
    });
    return { argv, hooks: (Bun.TOML.parse(argv.at(-1) ?? '') as Record<string, unknown>).hooks };
  };

  test('appends our same-event group to the whole profile table, preserving other events and settings flags', () => {
    const theirs = { Stop: [own], SessionStart: [own] };
    const flags = ['-c', `hooks=${tomlInline(theirs)}`, '--model', 'owner-model'];
    const result = overlay(flags);
    expect(result.argv).toContain(`-chooks=${tomlInline(theirs)}`);
    expect(result.argv).toContain('--model=owner-model');
    expect(result.hooks).toEqual({
      ...theirs,
      ...CODEX_SIGNAL_HOOKS,
      Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop],
      state: ourTrust({ Stop: 1 }),
    });
    expect(theirs.Stop).toEqual([own]);
  });

  test.each(['UserPromptSubmit', 'PreToolUse'] as const)(
    'keeps the person’s %s hook first and approves only ours',
    event => {
      const result = overlay(['-c', `hooks.${event}=${tomlInline([own])}`]);
      expect(result.hooks).toEqual({
        ...CODEX_SIGNAL_HOOKS,
        [event]: [own, ...CODEX_SIGNAL_HOOKS[event]],
        state: ourTrust({ [event]: 1 }),
      });
    },
  );

  test('combines dotted keys in every config flag spelling, with repeated keys taking the last value', () => {
    for (const flags of [
      ['-c', `hooks.Stop=${tomlInline([own])}`],
      ['--config', `hooks.Stop=${tomlInline([own])}`],
      [`--config=hooks.Stop=${tomlInline([own])}`],
      ['-chooks.Stop=[]', `-chooks.Stop=${tomlInline([own])}`],
      ['-c=hooks.Stop=[]', `-chooks.Stop=${tomlInline([own])}`],
      // Codex reads both as `hooks.Stop`: unseen here, the person's hook would be replaced by ours and never asked about.
      ['-c', `=hooks.Stop=${tomlInline([own])}`],
      [`-c=hooks.Stop=${tomlInline([own])}`],
    ]) {
      expect(overlay(flags).hooks).toEqual({
        ...CODEX_SIGNAL_HOOKS,
        Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop],
        state: ourTrust({ Stop: 1 }),
      });
    }
  });

  test('applies whole and dotted session flags in launch order', () => {
    expect(overlay(['-chooks={Stop=[]}', `-chooks.PreCompact=${tomlInline([own])}`]).hooks).toEqual({
      ...CODEX_SIGNAL_HOOKS,
      Stop: [...CODEX_SIGNAL_HOOKS.Stop],
      PreCompact: [own, ...CODEX_SIGNAL_HOOKS.PreCompact],
      state: ourTrust({ PreCompact: 1 }),
    });
    expect(overlay(['-chooks={}']).hooks).toEqual(OUR_HOOKS);
    expect(overlay([`-chooks.Stop=${tomlInline([own])}`, '-chooks={}']).hooks).toEqual(OUR_HOOKS);
  });

  test('approves our six texts at their places and no hook of the person, however many stand before ours', () => {
    const flags = [`-chooks.Stop=${tomlInline([own, own])}`, `-chooks.SessionStart=${tomlInline([own])}`];
    const hooks = overlay(flags).hooks as { state: Record<string, unknown> };
    expect(hooks.state).toEqual(ourTrust({ Stop: 2 }));
    expect(Object.keys(hooks.state)).toHaveLength(6);
    // A copy of our own text the person put in is theirs: it stands at another place, and only ours is approved.
    const copied = overlay([`-chooks.Stop=${tomlInline(CODEX_SIGNAL_HOOKS.Stop)}`]).hooks as typeof hooks;
    expect(Object.keys(copied.state)).not.toContain('/<session-flags>/config.toml:stop:0:0');
  });

  test('leaves trust entries the person passes on the command line alone, and then adds nothing of ours', () => {
    const theirs = { '/x/hooks.json:stop:0:0': { trusted_hash: 'sha256:theirs' } };
    for (const assignment of [
      `hooks=${tomlInline({ Stop: [own], state: theirs })}`,
      `hooks.state=${tomlInline(theirs)}`,
      'hooks.state."/x/hooks.json:stop:0:0".trusted_hash="sha256:theirs"',
    ])
      expect(codexSignalArguments('0.170.0', ['-c', assignment])).toEqual([]);
  });

  test('omits only our overlay for unparsable or unsafe hook values and deeper keys', () => {
    for (const assignment of [
      'hooks={Stop=not-toml}',
      'hooks="opaque"',
      'hooks.Stop="opaque"',
      'hooks.Stop.command="opaque"',
      '"hooks.Stop"=[]',
      'hooks."Stop.extra"=[]',
      'hooks."Stop"=[]',
      '"hooks"={Stop=[]}',
      'hooks . Stop=[]',
      '\u0085hooks.Stop=[]',
      'hooks={}\nother=[]',
      'hooks.Stop=[]\nhooks.SessionStart=[]',
    ]) {
      const flags = ['-c', assignment];
      expect(codexSignalArguments('0.170.0', flags)).toEqual([]);
      expect(
        buildCodexLaunchArgv({
          executable: 'codex',
          settingsFlags: flags,
          harnessFlags: codexSignalArguments('0.170.0', flags),
        }),
      ).toEqual(['codex', `-c${assignment}`]);
    }
    // A float would come back as an integer, which is another hook to Codex. Digits and dots inside a text are no float.
    const input = 'hooks.PreToolUse=[{hooks=[{type="mcp_tool",server="s",tool="t",input={ratio=1.0}}]}]';
    expect(codexSignalArguments('0.170.0', ['-c', input])).toEqual([]);
    const words = 'hooks.PreToolUse=[{hooks=[{type="command",command="run \\"v1.0\\" 2e3"}]}]';
    expect(codexSignalArguments('0.170.0', ['-c', words])).toHaveLength(2);
    expect(codexSignalArguments('0.170.0', ['-chooks.Stop=[{date=2026-01-01}]'])).toEqual([]);
    expect(codexSignalArguments('0.170.0', ['-chooks.Stop=[{timeout=9007199254740992.0}]'])).toEqual([]);
    expect(codexSignalArguments('0.170.0', ['-chooks.Stop=[{timeout=9223372036854775807}]'])).toEqual([]);
  });
});

describe('whether a Codex reads the approval of our six hooks as meant', () => {
  const PLACES = Object.keys(ourTrust({ Stop: 1 }));
  const commands = Object.values(CODEX_SIGNAL_HOOKS).map(groups => groups[0].hooks[0].command);
  const listed = () => [
    { key: '/<session-flags>/config.toml:stop:0:0', command: 'exit 0', enabled: true, trustStatus: 'untrusted' },
    ...PLACES.map((key, at) => ({ key, command: commands[at], enabled: true, trustStatus: 'trusted' })),
  ];
  const answer = (hooks: unknown) => ({ data: [{ cwd: '/work', hooks, warnings: [], errors: [] }] });

  test("asks about exactly a launch's overlay with a stranger's hook before ours", () => {
    const actual = codexSignalCheckArguments('0.170.0');
    const parsed = Bun.TOML.parse(actual[1] ?? '') as { hooks: { Stop: unknown[]; state: unknown } };
    expect(parsed.hooks.Stop).toEqual([
      { hooks: [{ type: 'command', command: 'exit 0' }] },
      ...CODEX_SIGNAL_HOOKS.Stop,
    ]);
    expect(parsed.hooks.state).toEqual(ourTrust({ Stop: 1 }));
    expect(codexSignalCheckArguments('0.169.0')).toEqual([]);
  });

  test('is a yes only when all six are trusted and on and the stranger is not trusted', () => {
    expect(codexSignalHooksTrusted(answer(listed()))).toBe(true);
    // A hook of the machine's own configuration beside them is not our business.
    const managed = { key: '/etc/codex/x:stop:0:0', command: 'x', enabled: true, trustStatus: 'managed' };
    expect(codexSignalHooksTrusted(answer([...listed(), managed]))).toBe(true);
    for (const at of [1, 2, 3, 4, 5, 6])
      for (const change of [
        { trustStatus: 'modified' },
        { trustStatus: 'untrusted' },
        { enabled: false },
        { command: 'x' },
        { key: 'x' },
      ])
        expect(
          codexSignalHooksTrusted(
            answer(listed().map((hook, index) => (index === at ? { ...hook, ...change } : hook))),
          ),
        ).toBe(false);
    for (const trustStatus of ['trusted', 'managed', undefined])
      expect(
        codexSignalHooksTrusted(answer(listed().map((hook, at) => (at === 0 ? { ...hook, trustStatus } : hook)))),
      ).toBe(false);
    expect(codexSignalHooksTrusted(answer(listed().slice(1)))).toBe(false);
    expect(codexSignalHooksTrusted(answer([...listed(), ...listed()]))).toBe(false);
  });

  test('is a no for an answer in another shape', () => {
    for (const result of [
      undefined,
      null,
      [],
      'x',
      {},
      { data: {} },
      { data: [null, {}, { hooks: {} }] },
      answer([null, 1]),
    ])
      expect(codexSignalHooksTrusted(result)).toBe(false);
  });
});
