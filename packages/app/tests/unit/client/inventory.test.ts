import { describe, expect, test } from 'bun:test';
import { parseInventory, standings, wholeDaemonBlocked } from '../../../src/client/inventory.ts';
import { blockedLine, compareVersions, remedyFor, wholeDaemonSentence } from '../../../src/client/sentences.ts';
import { CORE, inventoryOf, surface } from './fixtures.ts';

const board = surface('board');
const agenda = surface('agenda', { consumes: ['board'] });
const compiled = [...CORE, board, agenda];

describe('parseInventory', () => {
  test('reads the strict inventory', () => {
    const inventory = parseInventory(inventoryOf(compiled));
    expect(inventory.kind).toBe('read');
  });

  test('a daemon in simple mode says so; one that does not, or says anything but true, is not in it', () => {
    const body = inventoryOf(compiled) as object;
    expect(parseInventory({ ...body, simpleMode: true })).toMatchObject({ kind: 'read', simpleMode: true });
    expect('simpleMode' in parseInventory(body)).toBe(false);
    expect(parseInventory({ ...body, simpleMode: false }).kind).toBe('unreadable');
  });

  test('a different protocol is a protocol mismatch, not damage', () => {
    expect(parseInventory({ protocol: 2, plugins: [] })).toEqual({ kind: 'protocol-mismatch', daemonProtocol: 2 });
  });

  test('an unknown field is refused (strict wire schema)', () => {
    expect(parseInventory({ protocol: 1, plugins: [], extra: true }).kind).toBe('unreadable');
    expect(parseInventory({ protocol: 1, plugins: [{ id: 'a', on: true, contract: 'x', more: 1 }] }).kind).toBe(
      'unreadable',
    );
  });

  test('a duplicate id is damage', () => {
    const body = {
      protocol: 1,
      plugins: [
        { id: 'a', on: true, contract: 'x' },
        { id: 'a', on: false, contract: 'x' },
      ],
    };
    expect(parseInventory(body).kind).toBe('unreadable');
  });

  test('not an object is damage', () => {
    expect(parseInventory('nope').kind).toBe('unreadable');
    expect(parseInventory(null).kind).toBe('unreadable');
  });
});

describe('standings', () => {
  test('before the bootstrap read every package waits', () => {
    for (const standing of standings(undefined, compiled).values()) {
      expect(standing).toEqual({ state: 'blocked', reason: 'unread' });
    }
  });

  test('present, on and the same hash is allowed', () => {
    const result = standings(parseInventory(inventoryOf(compiled)), compiled);
    expect(result.get('board')).toEqual({ state: 'allowed' });
  });

  test('missing, off and different are blocked', () => {
    const inventory = parseInventory(inventoryOf(compiled, { board: null, agenda: { on: false } }));
    const result = standings(inventory, compiled);
    expect(result.get('board')).toEqual({ state: 'blocked', reason: 'missing' });
    expect(result.get('agenda')).toEqual({ state: 'blocked', reason: 'off' });
    const different = standings(parseInventory(inventoryOf(compiled, { board: { contract: 'other' } })), compiled);
    expect(different.get('board')).toEqual({ state: 'blocked', reason: 'different' });
    expect(different.get('agenda')).toEqual({ state: 'allowed' });
  });

  test('a consumer whose hash also changed names the consumed package', () => {
    const inventory = parseInventory(inventoryOf(compiled, { board: { contract: 'b2' }, agenda: { contract: 'a2' } }));
    expect(standings(inventory, compiled).get('agenda')).toEqual({
      state: 'blocked',
      reason: 'different',
      via: 'board',
    });
  });

  test('a core hash mismatch blocks everything', () => {
    const inventory = parseInventory(inventoryOf(compiled, { gate: { contract: 'g2' } }));
    for (const standing of standings(inventory, compiled).values()) {
      expect(standing).toEqual({ state: 'blocked', reason: 'core' });
    }
    expect(wholeDaemonBlocked(inventory, compiled)).toBe(true);
  });

  test('a protocol mismatch and an unreadable answer block everything', () => {
    expect(wholeDaemonBlocked({ kind: 'protocol-mismatch', daemonProtocol: 2 }, compiled)).toBe(true);
    expect(standings({ kind: 'unreadable' }, compiled).get('board')).toEqual({
      state: 'blocked',
      reason: 'unreadable',
    });
    expect(wholeDaemonBlocked(undefined, compiled)).toBe(false);
  });
});

describe('sentences', () => {
  test('versions compare by semver core', () => {
    expect(compareVersions('5.1.0', '5.0.9')).toBe(1);
    expect(compareVersions('5.0.0', '5.0.0-rc.1')).toBe(0);
    expect(compareVersions('nonsense', '0.0.1')).toBe(-1);
  });

  describe('remedyFor: the version first, then the build stamp', () => {
    const app = (version: string, build: number) => ({ version, build });

    test('a daemon that answered no health: reload the app', () => {
      expect(remedyFor(app('5.0.0', 100), undefined)).toBe('reload-app');
    });

    test('a different version decides, whatever the stamps say', () => {
      expect(remedyFor(app('5.1.0', 1), { version: '5.0.0', build: 999 })).toBe('update-daemon');
      expect(remedyFor(app('5.0.0', 999), { version: '5.1.0', build: 1 })).toBe('reload-app');
    });

    test('one version, a daemon that says no stamp: it predates the stamp, update it', () => {
      expect(remedyFor(app('5.0.0', 100), { version: '5.0.0' })).toBe('update-daemon');
    });

    test('one version: the bigger stamp is newer', () => {
      expect(remedyFor(app('5.0.0', 200), { version: '5.0.0', build: 100 })).toBe('update-daemon');
      expect(remedyFor(app('5.0.0', 100), { version: '5.0.0', build: 200 })).toBe('reload-app');
    });

    test('one version, equal stamps: the same build, which neither reload nor update fixes', () => {
      expect(remedyFor(app('5.0.0', 100), { version: '5.0.0', build: 100 })).toBe('same-build');
    });

    test('one version, both stamps 0 (two source runs): cannot tell, so the cheap reload', () => {
      expect(remedyFor(app('5.0.0', 0), { version: '5.0.0', build: 0 })).toBe('reload-app');
    });
  });

  test('the whole-daemon sentence for the same build says it is a bug and names no command', () => {
    expect(wholeDaemonSentence('same-build')).toContain('That is a bug');
    expect(wholeDaemonSentence('same-build')).not.toContain('fy update');
  });

  test('the one line per blocked package', () => {
    const titleOf = (id: string) => (id === 'board' ? 'Board' : id);
    expect(blockedLine('Board', { state: 'allowed' }, 'reload-app', titleOf)).toBeUndefined();
    expect(blockedLine('Board', { state: 'blocked', reason: 'different' }, 'update-daemon', titleOf)).toBe(
      'Update this daemon to use Board: `fy update`.',
    );
    expect(blockedLine('Board', { state: 'blocked', reason: 'different' }, 'reload-app', titleOf)).toBe(
      'Reload the app to use Board.',
    );
    expect(
      blockedLine('Agenda', { state: 'blocked', reason: 'different', via: 'board' }, 'update-daemon', titleOf),
    ).toBe('Agenda needs Board, which needs an update: `fy update`.');
    expect(blockedLine('Board', { state: 'blocked', reason: 'core' }, 'reload-app', titleOf)).toBe(
      wholeDaemonSentence('reload-app'),
    );
  });

  test('a plugin an OLDER daemon does not list says to update it, with the command; otherwise it is plainly not available', () => {
    const titleOf = (id: string) => id;
    expect(blockedLine('Connector', { state: 'blocked', reason: 'missing' }, 'update-daemon', titleOf)).toBe(
      'Connector is not on this daemon, which is older than this app: run `fy update` on that machine.',
    );
    expect(blockedLine('Connector', { state: 'blocked', reason: 'missing' }, 'reload-app', titleOf)).toBe(
      'Connector is not available to this device on this daemon.',
    );
  });
});
