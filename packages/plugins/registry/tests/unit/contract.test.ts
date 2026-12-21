import { describe, expect, test } from 'bun:test';
import { registriesConformance, fakeRegistry } from '../../contract/testing/index.ts';
import {
  RegistryDigestSchema,
  RegistryShareCodeSchema,
  type RegistryApprovedPart,
  type RegistryPartProvider,
} from '../../contract/index.ts';

const approved: RegistryApprovedPart = {
  installId: `cin_${'A'.repeat(22)}`,
  part: {
    id: 'example',
    kind: 'harness',
    name: 'example',
    payload: { key: 'example', command: ['example', '--stdio'] },
  },
  target: { scope: 'machine' },
  provenance: {
    source: 'registry',
    publisher: `fy_daemon_${'D'.repeat(43)}`,
    publisherName: 'Example',
    registryId: `cat_${'B'.repeat(22)}`,
    registryName: 'Examples',
    itemId: `itm_${'C'.repeat(22)}`,
    kind: 'plugin',
    name: 'example',
    version: 1,
    digest: `sha256:${'0'.repeat(64)}`,
  },
};

registriesConformance('fakeRegistry', () =>
  fakeRegistry(
    [
      {
        id: `cin_${'A'.repeat(22)}`,
        registry: `cat_${'B'.repeat(22)}`,
        item: `itm_${'C'.repeat(22)}`,
        kind: 'plugin',
        digest: `sha256:${'0'.repeat(64)}`,
      },
    ],
    [approved],
  ),
);

describe('registries wire', () => {
  test('the fake wires the optional provider reader with only that provider kind', async () => {
    let read: (() => Promise<readonly RegistryApprovedPart[]>) | undefined;
    const provider = {
      kind: 'harness',
      approvedReader: (value: typeof read) => {
        read = value;
      },
    } as RegistryPartProvider;
    fakeRegistry([], [approved, { ...approved, part: { ...approved.part, kind: 'other' } }], [provider]);
    expect(await read?.()).toEqual([approved]);
  });
  test('the fake returns current approved payloads by kind without exposing mutable shared state', async () => {
    const subject = fakeRegistry([], [approved]);
    const actual = await subject.approvedParts('harness');
    expect(actual).toEqual([approved]);
    actual[0]!.part.name = 'changed by reader';
    expect(await subject.approvedParts('harness')).toEqual([approved]);
    expect(await subject.approvedParts('other')).toEqual([]);
  });
  test('a share code and a digest have one exact shape', () => {
    expect(RegistryShareCodeSchema.safeParse(`fy_share_${'x'.repeat(22)}`).success).toBe(true);
    expect(RegistryShareCodeSchema.safeParse(`fy_share_${'x'.repeat(21)}`).success).toBe(false);
    expect(RegistryDigestSchema.safeParse(`sha256:${'A'.repeat(64)}`).success).toBe(false);
  });
});
