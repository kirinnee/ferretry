import { describe, expect, it } from 'bun:test';
import type { RegistryClient } from '../../../../app/features/registries/registries-api.ts';
import {
  readLinkStore,
  previewDownloadLink,
  makeDownloadLink,
  listDownloadLinks,
  copyDownloadLink,
  endDownloadLink,
} from '../../../../app/features/registries/registry-links-api.ts';
import { downloadPreview, madeDownload, downloadList, LINK_ID } from '../support/download-links.ts';
import { DIGEST, ITEM } from '../support/registry-views.ts';

function recorder(answer: unknown) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = {
    request: async (path: string, schema: { parse(value: unknown): unknown }, init?: RequestInit) => {
      calls.push({ path, init });
      return schema.parse(answer);
    },
  } as unknown as RegistryClient;
  return { calls, client };
}
describe('download-link owner API', () => {
  it('checks store status, then previews an exact version without minting it', async () => {
    const status = recorder({ available: true, sentence: 'Ready' });
    expect((await readLinkStore(status.client)).available).toBe(true);
    expect(status.calls[0]?.path).toBe('/v1/registry-links/store');
    const preview = recorder(downloadPreview());
    expect((await previewDownloadLink(preview.client, { itemId: ITEM, version: 2 })).digest).toBe(DIGEST);
    expect(preview.calls[0]?.init?.method).toBe('POST');
    expect(preview.calls[0]?.path).toBe('/v1/registry-links/preview');
  });
  it('makes the reviewed copy; schema refuses an invalid audience/expiry before a request', async () => {
    const mint = recorder(madeDownload());
    expect(
      (
        await makeDownloadLink(mint.client, {
          item: { itemId: ITEM, version: 2, digest: DIGEST },
          kind: 'one-time',
          expires: '1d',
        })
      ).url,
    ).toBe(madeDownload().url);
    expect(JSON.parse(String(mint.calls[0]?.init?.body)).item.digest).toBe(DIGEST);
    expect(mint.calls[0]?.path).toBe('/v1/registry-links');
    await expect(
      makeDownloadLink(mint.client, {
        item: { itemId: ITEM, version: 2, digest: DIGEST },
        kind: 'one-time',
        expires: 'never',
      }),
    ).rejects.toThrow();
    expect(mint.calls).toHaveLength(1);
  });
  it('lists globally and by item without returning an address', async () => {
    const list = recorder(downloadList());
    expect((await listDownloadLinks(list.client)).links[0]).not.toHaveProperty('url');
    await listDownloadLinks(list.client, ITEM);
    expect(list.calls.map(call => call.path)).toEqual(['/v1/registry-links', `/v1/registry-links?itemId=${ITEM}`]);
  });
  it('asks for a public address only on Copy; ending calls the idempotent delete', async () => {
    const copy = recorder({ url: madeDownload().url });
    await copyDownloadLink(copy.client, LINK_ID);
    expect(copy.calls[0]).toEqual({ path: `/v1/registry-links/${LINK_ID}/copy`, init: { method: 'POST' } });
    const end = recorder(madeDownload({ state: 'ended' }).link);
    expect((await endDownloadLink(end.client, LINK_ID)).state).toBe('ended');
    expect(end.calls[0]?.init?.method).toBe('DELETE');
    expect(end.calls[0]?.path).toBe(`/v1/registry-links/${LINK_ID}`);
  });
});
