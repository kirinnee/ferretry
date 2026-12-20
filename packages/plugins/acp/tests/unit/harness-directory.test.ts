import { describe, expect, test } from 'bun:test';
import type { Harness, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { fenced, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { AcpInstalledHarnessSchema, type AcpInstalledHarness } from '../../contract/harness-directory.ts';
import { AcpEntryDirectory } from '../../daemon/lib/harness-directory.ts';
import { AcpEntryInstaller, type HarnessEntryStore } from '../../daemon/lib/harness-install.ts';

const row = AcpInstalledHarnessSchema.parse({
  owner: 'part-1@machine',
  provenance: { source: 'fixture' },
  scope: { kind: 'machine' },
  entry: { key: 'example', title: 'Example', version: '1.0.0', command: ['agent', '--stdio'] },
});
const draft = ({ provenance: _provenance, ...value }: AcpInstalledHarness) => value;
const spec = sampleLaunchSpec('acp:example');
const fingerprint = (value: AcpInstalledHarness | undefined) => JSON.stringify(value ?? null);

function memory(initial?: AcpInstalledHarness) {
  let current = initial;
  const writes: (AcpInstalledHarness | undefined)[] = [];
  const store: HarnessEntryStore = {
    read: async () => current,
    fingerprint,
    replace: async (_key, expected, next) => {
      if (fingerprint(current) !== expected) throw new Error('changed');
      current = next;
      writes.push(next);
    },
  };
  return {
    store,
    writes,
    entries: () => (current === undefined ? [] : [current]),
    set: (value: AcpInstalledHarness | undefined) => {
      current = value;
    },
    current: () => current,
  };
}

describe('approved ACP entries resolve only their own namespace and scope', () => {
  test('an old Harness refuses after revoke or replacement, even when retained by its caller', async () => {
    const m = memory(row);
    const proofs: ((spec: LaunchSpec) => Promise<boolean>)[] = [];
    const subject = new AcpEntryDirectory({ ...m.store, entries: m.entries }, (entry, approved) => {
      proofs.push(approved);
      return { key: `acp:${entry.key}` } as Harness;
    });
    expect(subject.keys()).toEqual(['acp:example']);
    expect(subject.resolve('example')).toBeUndefined();
    expect(subject.resolve('acp:unknown')).toBeUndefined();
    expect(subject.resolve('acp:example')?.key).toBe('acp:example');
    expect(await proofs[0]?.(spec)).toBe(true);
    m.set({ ...row, entry: { ...row.entry, version: '2.0.0' } });
    expect(await proofs[0]?.(spec)).toBe(false);
    m.set(undefined);
    expect(await proofs[0]?.(spec)).toBe(false);
    expect(subject.keys()).toEqual([]);
    expect(subject.resolve('acp:example')).toBeUndefined();
  });

  test.each([
    { scope: { kind: 'project' as const, root: '/project' }, launch: { folder: fenced('/project') }, allowed: true },
    {
      scope: { kind: 'project' as const, root: '/project/' },
      launch: { folder: fenced('/project/sub') },
      allowed: true,
    },
    {
      scope: { kind: 'project' as const, root: '/project' },
      launch: { folder: fenced('/project-other') },
      allowed: false,
    },
    { scope: { kind: 'runtime' as const, runtime: 'named' }, launch: { runtime: 'named' }, allowed: true },
    { scope: { kind: 'runtime' as const, runtime: 'named' }, launch: {}, allowed: false },
  ])('matches the installed target %j', async ({ scope, launch, allowed }) => {
    const m = memory({ ...row, scope });
    let proof: ((spec: LaunchSpec) => Promise<boolean>) | undefined;
    const subject = new AcpEntryDirectory({ ...m.store, entries: m.entries }, (_entry, approved) => {
      proof = approved;
      return {} as Harness;
    });
    subject.resolve('acp:example');
    expect(await proof?.({ ...spec, ...launch })).toBe(allowed);
  });

  test('a damaged durable read or missing installed quirk fails closed', async () => {
    const m = memory(row);
    let proof: ((spec: LaunchSpec) => Promise<boolean>) | undefined;
    const subject = new AcpEntryDirectory(
      {
        entries: m.entries,
        read: async () => {
          throw new Error('damaged');
        },
      },
      (_entry, approved) => {
        proof = approved;
        return {} as Harness;
      },
    );
    subject.resolve('acp:example');
    expect(await proof?.(spec)).toBe(false);
    expect(
      new AcpEntryDirectory({ ...m.store, entries: m.entries }, () => {
        throw new Error('quirk absent');
      }).resolve('acp:example'),
    ).toBeUndefined();
  });
});

describe('the registry transaction owns install, removal, and rollback', () => {
  test('preparation reads only; approved apply installs; rollback removes and is idempotent', async () => {
    const m = memory();
    const subject = new AcpEntryInstaller(m.store);
    const prepared = await subject.prepare(draft(row));
    expect(m.writes).toEqual([]);
    expect(prepared.view).toMatchObject({ destination: 'acp:example', fingerprint: 'null' });
    expect(prepared.view.review[0]?.text).toContain('--stdio');
    await prepared.rollback();
    expect(m.writes).toEqual([]);
    expect(await prepared.apply(row.provenance)).toEqual({ installed: row });
    expect(m.current()).toEqual(row);
    await prepared.rollback();
    expect(m.current()).toBeUndefined();
    await prepared.rollback();
    expect(m.writes).toHaveLength(2);
  });

  test('an update needs the exact prior receipt and restores it on rollback', async () => {
    const m = memory(row);
    const subject = new AcpEntryInstaller(m.store);
    const updated = { ...row, entry: { ...row.entry, version: '2.0.0' } };
    await expect(subject.prepare(draft(updated))).rejects.toThrow('owns');
    await expect(subject.prepare(draft({ ...updated, owner: 'other' }), row)).rejects.toThrow('owns');
    await expect(subject.prepare(draft(updated), updated)).rejects.toThrow('owns');
    const prepared = await subject.prepare(draft(updated), row);
    await prepared.apply(row.provenance);
    expect(m.current()).toEqual(updated);
    await prepared.rollback();
    expect(m.current()).toEqual(row);
  });

  test('a stale review refuses and rollback never overwrites a foreign edit', async () => {
    const m = memory();
    const subject = new AcpEntryInstaller(m.store);
    const prepared = await subject.prepare(draft(row));
    const foreign = { ...row, owner: 'other' };
    m.set(foreign);
    await expect(prepared.apply(row.provenance)).rejects.toThrow('changed');
    await expect(prepared.rollback()).rejects.toThrow('changed');
    expect(m.current()).toEqual(foreign);
  });

  test('removal checks the receipt, revokes on apply, and restores on rollback', async () => {
    const m = memory(row);
    const subject = new AcpEntryInstaller(m.store);
    const prepared = await subject.prepareRemove(row);
    await prepared.rollback();
    expect(m.writes).toEqual([]);
    await prepared.apply();
    expect(m.current()).toBeUndefined();
    await prepared.rollback();
    expect(m.current()).toEqual(row);
    await prepared.rollback();
    expect(m.writes).toHaveLength(2);
    m.set({ ...row, owner: 'other' });
    await expect(subject.prepareRemove(row)).rejects.toThrow('edited');
  });

  test('rollback repairs a partial apply and refuses to erase a new install after removal', async () => {
    const m = memory();
    let partial = true;
    const subject = new AcpEntryInstaller({
      ...m.store,
      replace: async (...args) => {
        await m.store.replace(...args);
        if (partial) {
          partial = false;
          throw new Error('write interrupted');
        }
      },
    });
    const prepared = await subject.prepare(draft(row));
    await expect(prepared.apply(row.provenance)).rejects.toThrow('interrupted');
    await prepared.rollback();
    expect(m.current()).toBeUndefined();
    m.set(row);
    const remove = await subject.prepareRemove(row);
    await remove.apply();
    m.set({ ...row, owner: 'new-install' });
    await expect(remove.rollback()).rejects.toThrow('changed');
  });
});
