import { describe, expect, test } from 'bun:test';
import { MachineUpdatedError, PluginPausedError } from '../../src/lib/guard.ts';
import { toolFailure } from '../../src/lib/tool-answers.ts';
import { UnreadableInventory } from '../../src/lib/client.ts';
import { buildRefusalOf, successorCommand } from '../../src/lib/tools-hand-over.ts';

describe('which refusals mean the daemon is another build', () => {
  test('a machine updated under a process that had seen it match, also through the tool answer that wraps it', () => {
    const updated = new MachineUpdatedError('mcp', 'updated');
    expect(buildRefusalOf(updated)).toBe('updated');
    expect(buildRefusalOf(toolFailure(updated))).toBe('updated');
  });

  test('a build this process never saw match: another protocol, a piece missing, a contract that differs, a plugin list it cannot read', () => {
    for (const reason of ['daemon-older', 'daemon-newer', 'missing', 'different', 'core'] as const)
      expect(buildRefusalOf(new PluginPausedError('mcp', reason, 'paused', true))).toBe('other');
    expect(buildRefusalOf(new UnreadableInventory('the plugin list is in a shape this fy does not know'))).toBe(
      'other',
    );
  });

  test('a plugin turned off, a daemon away and any other failure are not a build', () => {
    expect(buildRefusalOf(new PluginPausedError('board', 'off', 'off'))).toBeUndefined();
    // A core piece that is not running is not a build either.
    expect(buildRefusalOf(new PluginPausedError('gate', 'core', 'gate is not running'))).toBeUndefined();
    expect(buildRefusalOf(toolFailure(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })))).toBeUndefined();
    expect(buildRefusalOf(new Error('boom'))).toBeUndefined();
    expect(buildRefusalOf(undefined)).toBeUndefined();
  });
});

describe('the name a fresh server is started by', () => {
  test('the harness’s own command word, and the binary’s name when a runtime runs its source', () => {
    expect(successorCommand('fy', 'fy')).toBe('fy');
    expect(successorCommand('/home/me/bin/fy5', 'fy')).toBe('/home/me/bin/fy5');
    expect(successorCommand('bun', 'fy')).toBe('fy');
    expect(successorCommand('/usr/bin/node', 'fy')).toBe('fy');
  });
});
