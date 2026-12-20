import { describe, expect, test } from 'bun:test';
import { FerretSignalRequestSchema } from '@ferretry/core-ferrets/contract';
import { CODEX_SIGNAL_HOOKS, codexSignalArguments, codexSignalCommand } from '../../daemon/lib/signal-hook.ts';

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
    const actual = codexSignalArguments();
    // Assert
    expect(actual[0]).toBe('-c');
    expect(Bun.TOML.parse(actual[1] ?? '')).toEqual({ hooks: CODEX_SIGNAL_HOOKS });
    expect(actual.join(' ')).not.toContain('hooks.json');
    expect(actual.join(' ')).not.toContain('trusted');
    expect(actual.join(' ')).not.toContain('features.hooks');
  });
});
