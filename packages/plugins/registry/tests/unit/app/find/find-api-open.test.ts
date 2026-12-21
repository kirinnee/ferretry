import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { readFindOpening, refusalOf } from '../../../../app/features/find/find-api.ts';
import {
  openSharedItem,
  openPublicFindItem,
  REGISTRY_LOCKED,
  REGISTRY_NO_LONGER_LISTS,
  REGISTRY_NOT_JOINED,
  type SharedPort,
} from '../../../../app/features/find/find-open.ts';
import { findClient, item } from '../support/find-fake.ts';

const PUBLISHER = `fy_daemon_${'p'.repeat(43)}`;
const REGISTRY = `cat_${'r'.repeat(22)}`;
const ITEM = `itm_${'i'.repeat(22)}`;
const target = { sheet: 'shared-item', publisher: PUBLISHER, registryId: REGISTRY, itemId: ITEM } as const;

describe('what a refusal means', () => {
  it('knows indexing, a stale cursor, a closed carrier and any other answer', () => {
    expect(refusalOf(new DaemonCallError(503, 'find_unavailable', 'x')).kind).toBe('indexing');
    expect(refusalOf(new DaemonCallError(400, 'invalid_cursor', 'x')).kind).toBe('cursor');
    expect(refusalOf(new DaemonCallError(0, 'carrier', 'x', undefined, true)).kind).toBe('unreachable');
    expect(refusalOf(new DaemonCallError(500, 'boom', 'x')).kind).toBe('failed');
    expect(refusalOf(new Error('x')).kind).toBe('failed');
  });
});

describe('opening a row', () => {
  it('reads the target the machine names, and none when it names none', async () => {
    const known = findClient(
      () => new Error('unused'),
      () => ({ item: item(1), open: target }),
    );
    expect(await readFindOpening(known.client, item(1).id)).toEqual({ item: item(1), open: target });
    const odd = findClient(
      () => new Error('unused'),
      () => ({ item: item(1), open: { sheet: 'public-item', list: 'mcp', key: 'k' } }),
    );
    expect((await readFindOpening(odd.client, item(1).id)).open).toEqual({
      sheet: 'public-item',
      list: 'mcp',
      key: 'k',
    });
    const none = findClient(
      () => new Error('unused'),
      () => ({ item: item(1) }),
    );
    expect((await readFindOpening(none.client, item(1).id)).open).toBeUndefined();
  });
  it('takes the public list key and exact version from the opened answer', () => {
    const opened = {
      item: item(1, { kind: 'mcp', version: '2.3.4' }),
      open: { sheet: 'public-item' as const, list: 'mcp', key: 'io.example/weather' },
    };
    expect(openPublicFindItem(opened)).toEqual({
      kind: 'public',
      start: {
        name: opened.item.name,
        kind: 'mcp',
        locator: { type: 'list', list: 'mcp', key: 'io.example/weather', version: '2.3.4' },
      },
    });
    expect(openPublicFindItem({ ...opened, item: item(1) }).kind).toBe('sentence');
    expect(openPublicFindItem({ item: item(1) }).kind).toBe('sentence');
  });
});

const sub = { daemonId: PUBLISHER, ownLabel: 'Studio' };
const view = { registryId: REGISTRY, manifest: { items: [{ itemId: ITEM }] } };
const members = (patch: Record<string, unknown>): SharedPort =>
  ({
    list: async () => [sub],
    browse: async () => ({ kind: 'ok', value: { registries: [view] } }),
    openItem: async () => ({ kind: 'ok', value: { marker: 'opened' } }),
    ...patch,
  }) as never;

describe('from a target to the sheet', () => {
  it("opens the existing sheet with the member registry and the publisher's own label", async () => {
    const opened = await openSharedItem(members({}), target);
    expect(opened).toEqual({ kind: 'sheet', shown: { marker: 'opened' } as never, publisherLabel: 'Studio' });
  });

  it('says why when it cannot, and never opens anything else', async () => {
    const sentence = async (patch: Record<string, unknown>) => {
      const result = await openSharedItem(members(patch), target);
      return result.kind === 'sentence' ? result.sentence : 'SHEET';
    };
    expect(await sentence({ list: async () => [] })).toBe(REGISTRY_NOT_JOINED);
    expect(await sentence({ browse: async () => ({ kind: 'refused' }) })).toBe(REGISTRY_LOCKED);
    expect(await sentence({ browse: async () => ({ kind: 'failed', problem: { sentence: 'Offline.' } }) })).toBe(
      'Offline.',
    );
    expect(await sentence({ browse: async () => ({ kind: 'ok', value: { registries: [] } }) })).toBe(
      REGISTRY_NO_LONGER_LISTS,
    );
    expect(
      await sentence({
        browse: async () => ({ kind: 'ok', value: { registries: [{ ...view, manifest: { items: [] } }] } }),
      }),
    ).toBe(REGISTRY_NO_LONGER_LISTS);
    expect(await sentence({ openItem: async () => ({ kind: 'refused' }) })).toBe(REGISTRY_LOCKED);
    expect(await sentence({ openItem: async () => ({ kind: 'failed', problem: { sentence: 'Gone.' } }) })).toBe(
      'Gone.',
    );
  });
});
