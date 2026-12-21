import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { McpRegistrySwitch } from '../../contract/index.ts';
import { loadSwitch, saveSwitch } from '../../daemon/adapters/state.ts';

/** A state port that answers what a test planned for each declared file, and remembers what was written. */
function port(answers: Record<string, unknown>) {
  const written: Array<[string, unknown]> = [];
  const state = {
    read: async (file: { name: string }) => answers[file.name] ?? { ok: true, value: undefined },
    write: async (file: { name: string }, value: unknown) => {
      written.push([file.name, value]);
    },
  } as unknown as StatePort;
  return { state, written };
}
const damaged = { ok: false, error: { file: 'x', reason: 'unparsable', sentence: 'damaged' } };

describe('the switch', () => {
  test('is on only when the file says so; absent or damaged is off', async () => {
    expect(await loadSwitch(port({ switch: { ok: true, value: { added: true } } }).state)).toBe(true);
    expect(await loadSwitch(port({ switch: { ok: true, value: { added: false } } }).state)).toBe(false);
    expect(await loadSwitch(port({}).state)).toBe(false);
    expect(await loadSwitch(port({ switch: damaged }).state)).toBe(false);
  });

  test('is written whole, to its own file', async () => {
    // Arrange
    const { state, written } = port({});

    // Act
    await saveSwitch(state, true);

    // Assert
    expect(written).toEqual([[McpRegistrySwitch.name, { added: true }]]);
  });
});
