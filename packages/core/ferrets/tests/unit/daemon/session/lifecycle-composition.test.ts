import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';

/**
 * The composition root binds the daemon's conversation leases to the shipped launch path. The holder moves from
 * this daemon's pid onto the pane's. `daemon/index.ts` is too large to boot here, so the pin reads what it wires.
 */

const ROOT = new URL('../../../../daemon/index.ts', import.meta.url);

describe('the composition root', () => {
  test('should hand the SAME leases to Ferrets’ launch, so the one place every pane opens holds its conversation', async () => {
    // Arrange
    const source = await readFile(ROOT, 'utf8');

    // Assert
    expect(source).toMatch(/vault: needs\.vault,\s*asks: needs\.asks,\s*leases: conversationLeases,/u);
  });

  test('should name the holder as this daemon’s pid, so a restarted daemon still reads a pane it launched as writing by its session', async () => {
    // Arrange
    const deps = await readFile(ROOT, 'utf8');

    // Assert
    expect(deps).toMatch(
      /registryLeaseSessions\(\s*registry,\s*async id => await sessionStore\.readState\(id\),\s*key => harnessOf\(key\)\?\.facts,\s*\),\s*process\.pid,/u,
    );
  });
});
