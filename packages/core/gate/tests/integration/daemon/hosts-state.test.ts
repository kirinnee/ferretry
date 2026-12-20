import { describe, expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import type { Instant } from '@ferretry/std';
import { HostsFile, type LinkedHost } from '../../../contract/index.ts';
import { StateHostStore } from '../../../daemon/adapters/hosts/state-hosts.ts';

const host: LinkedHost = {
  id: 'host-1',
  name: 'build box',
  key: 'MCowBQYDK2VwAyEAabcdefghijklmnopqrstuvwxyz0123456789ABCDEF',
  pairedAt: '2026-12-19T08:00:00.000Z' as Instant,
  local: false,
};

function folder() {
  const fs = state.createMemoryHostFs();
  return { fs, port: state.createStatePort({ home: '/home/test', pluginId: 'gate', files: [HostsFile], fs }) };
}

describe('the paired hosts on the kernel state', () => {
  test('a folder with no file has no hosts and nothing revoked, and what is written is read back', async () => {
    // Arrange
    const disk = folder();
    const subject = new StateHostStore(disk.port);

    // Act
    const before = await subject.read();
    await subject.write({ hosts: [host], revoked: [] });
    const after = await new StateHostStore(disk.port).read();
    await subject.write({ hosts: [], revoked: ['host-1'] });
    const revoked = await new StateHostStore(disk.port).read();

    // Assert
    expect(before).toEqual({ hosts: [], revoked: [] });
    expect(after).toEqual({ hosts: [host], revoked: [] });
    expect(revoked).toEqual({ hosts: [], revoked: ['host-1'] });
  });

  test('a file that cannot be read is an error, never an empty list that the next write would replace', async () => {
    // Arrange
    const unreadable = {
      read: async () => ({ ok: false, error: { sentence: 'hosts.json is damaged' } }),
    } as unknown as StatePort;
    const subject = new StateHostStore(unreadable);

    // Act + Assert
    await expect(subject.read()).rejects.toThrow('hosts.json is damaged');
  });
});
