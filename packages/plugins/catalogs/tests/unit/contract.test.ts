import { describe, expect, test } from 'bun:test';
import { catalogsConformance, fakeCatalogs } from '../../contract/testing/index.ts';
import {
  CatalogDigestSchema,
  CatalogShareCodeSchema,
  type CatalogApprovedPart,
  type CatalogPartProvider,
} from '../../contract/index.ts';

const approved: CatalogApprovedPart = {
  installId: `cin_${'A'.repeat(22)}`,
  part: {
    id: 'example',
    kind: 'harness',
    name: 'example',
    payload: { key: 'example', command: ['example', '--stdio'] },
  },
  target: { scope: 'machine' },
  provenance: {
    publisher: `fy_daemon_${'D'.repeat(43)}`,
    publisherName: 'Example',
    catalogId: `cat_${'B'.repeat(22)}`,
    catalogName: 'Examples',
    itemId: `itm_${'C'.repeat(22)}`,
    kind: 'plugin',
    name: 'example',
    version: 1,
    digest: `sha256:${'0'.repeat(64)}`,
  },
};

catalogsConformance('fakeCatalogs', () =>
  fakeCatalogs(
    [
      {
        id: `cin_${'A'.repeat(22)}`,
        catalog: `cat_${'B'.repeat(22)}`,
        item: `itm_${'C'.repeat(22)}`,
        kind: 'plugin',
        digest: `sha256:${'0'.repeat(64)}`,
      },
    ],
    [approved],
  ),
);

describe('catalogs wire', () => {
  test('the fake wires the optional provider reader with only that provider kind', async () => {
    let read: (() => Promise<readonly CatalogApprovedPart[]>) | undefined;
    const provider = {
      kind: 'harness',
      approvedReader: (value: typeof read) => {
        read = value;
      },
    } as CatalogPartProvider;
    fakeCatalogs([], [approved, { ...approved, part: { ...approved.part, kind: 'other' } }], [provider]);
    expect(await read?.()).toEqual([approved]);
  });
  test('the fake returns current approved payloads by kind without exposing mutable shared state', async () => {
    const subject = fakeCatalogs([], [approved]);
    const actual = await subject.approvedParts('harness');
    expect(actual).toEqual([approved]);
    actual[0]!.part.name = 'changed by reader';
    expect(await subject.approvedParts('harness')).toEqual([approved]);
    expect(await subject.approvedParts('other')).toEqual([]);
  });
  test('a share code and a digest have one exact shape', () => {
    expect(CatalogShareCodeSchema.safeParse(`fy_share_${'x'.repeat(22)}`).success).toBe(true);
    expect(CatalogShareCodeSchema.safeParse(`fy_share_${'x'.repeat(21)}`).success).toBe(false);
    expect(CatalogDigestSchema.safeParse(`sha256:${'A'.repeat(64)}`).success).toBe(false);
  });
});
