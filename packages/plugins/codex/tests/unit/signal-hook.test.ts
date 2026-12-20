import { describe, expect, test } from 'bun:test';
import { FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import { CODEX_SIGNAL_HOOKS, codexSignalArguments, codexSignalCommand } from '../../daemon/lib/signal-hook.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { tomlInline } from '../../daemon/lib/toml.ts';

describe('Codex native Warden readings', () => {
  test('maps native events to the shared readings without inventing idle notifications', () => {
    // Arrange
    const expected = {
      Stop: 'turn-done',
      PermissionRequest: 'waiting-permission',
      PreCompact: 'compaction-start',
      PostCompact: 'compaction-done',
    } as const;
    // Act / Assert
    expect(Object.keys(CODEX_SIGNAL_HOOKS)).toEqual(Object.keys(expected));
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
    expect(Bun.TOML.parse(actual[1] ?? '')).toEqual({ hooks: CODEX_SIGNAL_HOOKS });
    expect(actual.join(' ')).not.toContain('hooks.json');
    expect(actual.join(' ')).not.toContain('trusted');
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
  const overlay = (flags: readonly string[], configured?: unknown) => {
    const argv = buildCodexLaunchArgv({
      executable: 'codex',
      settingsFlags: flags,
      harnessFlags: codexSignalArguments('0.170.0', flags, configured),
    });
    return { argv, hooks: (Bun.TOML.parse(argv.at(-1) ?? '') as Record<string, unknown>).hooks };
  };

  test('appends our same-event group to the whole profile table, preserving other events and settings flags', () => {
    const theirs = { Stop: [own], SessionStart: [own] };
    const flags = ['-c', `hooks=${tomlInline(theirs)}`, '--model', 'owner-model'];
    const result = overlay(flags);
    expect(result.argv).toContain(`-chooks=${tomlInline(theirs)}`);
    expect(result.argv).toContain('--model=owner-model');
    expect(result.hooks).toEqual({ ...theirs, ...CODEX_SIGNAL_HOOKS, Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop] });
    expect(theirs.Stop).toEqual([own]);
  });

  test('combines dotted keys in every config flag spelling, with repeated keys taking the last value', () => {
    for (const flags of [
      ['-c', `hooks.Stop=${tomlInline([own])}`],
      ['--config', `hooks.Stop=${tomlInline([own])}`],
      [`--config=hooks.Stop=${tomlInline([own])}`],
      ['-chooks.Stop=[]', `-chooks.Stop=${tomlInline([own])}`],
      ['-c=hooks.Stop=[]', `-chooks.Stop=${tomlInline([own])}`],
    ]) {
      expect(overlay(flags).hooks).toEqual({ ...CODEX_SIGNAL_HOOKS, Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop] });
    }
  });

  test('starts with settings-document hooks, then applies whole and dotted flags in launch order', () => {
    expect(overlay([], { Stop: [own], SessionStart: [own] }).hooks).toEqual({
      ...CODEX_SIGNAL_HOOKS,
      Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop],
      SessionStart: [own],
    });
    expect(overlay(['-chooks={Stop=[]}', `-chooks.PreCompact=${tomlInline([own])}`], { Stop: [own] }).hooks).toEqual({
      ...CODEX_SIGNAL_HOOKS,
      Stop: [...CODEX_SIGNAL_HOOKS.Stop],
      PreCompact: [own, ...CODEX_SIGNAL_HOOKS.PreCompact],
    });
    expect(overlay(['-chooks={}'], { Stop: [own] }).hooks).toEqual({
      ...CODEX_SIGNAL_HOOKS,
      Stop: [own, ...CODEX_SIGNAL_HOOKS.Stop],
    });
    expect(overlay([`-chooks.Stop=${tomlInline([own])}`, '-chooks={}']).hooks).toEqual(CODEX_SIGNAL_HOOKS);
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
    for (const configured of [null, [], 'opaque', { Stop: false }]) {
      expect(codexSignalArguments('0.170.0', [], configured)).toEqual([]);
    }
    expect(codexSignalArguments('0.170.0', [], { Stop: [{ date: new Date('2026-01-01') }] })).toEqual([]);
    expect(codexSignalArguments('0.170.0', [], { Stop: [{ integer: 1n }] })).toEqual([]);
    expect(codexSignalArguments('0.170.0', [], { Stop: [{ timeout: Number.MAX_SAFE_INTEGER + 1 }] })).toEqual([]);
    expect(codexSignalArguments('0.170.0', ['-chooks.Stop=[{timeout=9223372036854775807}]'])).toEqual([]);
  });
});
