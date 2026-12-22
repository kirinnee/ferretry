import { describe, expect, it } from 'bun:test';
import {
  allFromPublisher,
  installedItems,
  installedNames,
  installKey,
  inRegistry,
  itemNames,
  registryCopies,
} from '../../../../app/features/shared/shared-installs.ts';
import { installRecord } from '../support/registry-views.ts';

describe('installedNames', () => {
  const base = installRecord('skill', 'pdf-tools');
  const from = (publisher: string, itemId: string, name: string) => ({
    ...base,
    provenance: { ...base.provenance, publisher, itemId, name },
  });

  it('maps item id to the name the machine recorded, for one publisher only', () => {
    const names = installedNames(
      [from('fy_daemon_a', 'item_1', 'one'), from('fy_daemon_b', 'item_2', 'two')],
      'fy_daemon_a',
    );
    expect([...names]).toEqual([['item_1', 'one']]);
  });

  it('is empty when nothing came from that publisher', () => {
    expect(installedNames([from('fy_daemon_b', 'item_2', 'two')], 'fy_daemon_a').size).toBe(0);
  });
});

describe('installedItems and itemNames', () => {
  const base = installRecord('skill', 'pdf-tools');
  const at = (publisher: string, itemId: string, version: number, registryId = 'cat_one') => ({
    ...base,
    provenance: { ...base.provenance, publisher, itemId, version, registryId, name: `name-${itemId}` },
  });
  const machine = (name: string) => ({ connection: {} as never, name });

  it('keeps one install per item of the publisher, the oldest copy, the first machine on a tie', () => {
    const items = installedItems(
      [
        { machine: machine('one'), installs: [at('fy_daemon_a', 'item_1', 3), at('fy_daemon_b', 'item_2', 1)] },
        { machine: machine('two'), installs: [at('fy_daemon_a', 'item_1', 2), at('fy_daemon_a', 'item_3', 4)] },
        { machine: machine('three'), installs: [at('fy_daemon_a', 'item_1', 2)] },
      ],
      'fy_daemon_a',
    );
    expect([...items.keys()]).toEqual([installKey('cat_one', 'item_1'), installKey('cat_one', 'item_3')]);
    expect(items.get(installKey('cat_one', 'item_1'))?.version).toBe(2);
    expect(items.get(installKey('cat_one', 'item_1'))?.machine.name).toBe('two');
    expect(items.get(installKey('cat_one', 'item_3'))?.machine.name).toBe('two');
  });

  it('keeps the same item id in two registries apart, so one never stands for the other', () => {
    const items = installedItems(
      [
        {
          machine: machine('one'),
          installs: [at('fy_daemon_a', 'item_1', 1, 'cat_one'), at('fy_daemon_a', 'item_1', 5, 'cat_two')],
        },
      ],
      'fy_daemon_a',
    );
    expect(items.size).toBe(2);
    expect(inRegistry(items, 'cat_one').get('item_1')?.version).toBe(1);
    expect(inRegistry(items, 'cat_two').get('item_1')?.version).toBe(5);
    expect(inRegistry(items, 'cat_three').size).toBe(0);
  });

  it('names each item from its own record', () => {
    const items = installedItems(
      [{ machine: machine('one'), installs: [at('fy_daemon_a', 'item_1', 1)] }],
      'fy_daemon_a',
    );
    expect([...itemNames(inRegistry(items, 'cat_one'))]).toEqual([['item_1', 'name-item_1']]);
  });
});

describe('everything one publisher gave this person', () => {
  const base = installRecord('skill', 'pdf-tools');
  const machine = (name: string) => ({ connection: {} as never, name });
  const link = { ...base, provenance: { ...base.provenance, source: 'link' as const, publisher: 'fy_daemon_a' } };
  const registry = { ...base, provenance: { ...base.provenance, publisher: 'fy_daemon_a' } };
  const other = { ...base, provenance: { ...base.provenance, publisher: 'fy_daemon_b' } };

  it("counts installs from a signed link too, and only that publisher's", () => {
    const all = allFromPublisher(
      [{ machine: machine('one'), installs: [link as never, registry, other] }],
      'fy_daemon_a',
    );
    expect(all.map(entry => entry.install.provenance.source)).toEqual(['link', 'registry']);
  });
});

describe('registryCopies', () => {
  const base = installRecord('skill', 'pdf-tools');
  const machine = (name: string) => ({ connection: {} as never, name });
  const link = { ...base, provenance: { ...base.provenance, source: 'link' as const } };

  it('lists each registry install on each machine, named from its own record, and skips a signed-link install', () => {
    const copies = registryCopies([
      { machine: machine('one'), install: base },
      { machine: machine('two'), install: base },
      { machine: machine('one'), install: link as never },
    ]);
    expect(copies.map(copy => [copy.machine.name, copy.name, copy.version])).toEqual([
      ['one', 'pdf-tools', base.provenance.version],
      ['two', 'pdf-tools', base.provenance.version],
    ]);
    expect(copies[0]?.registryId).toBe(base.provenance.registryId);
  });
});
