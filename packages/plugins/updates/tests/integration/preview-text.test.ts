import { describe, expect, test } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import { previewTextUrl } from '../../contract/index.ts';
import { newestPreview } from '../../daemon/adapters/preview-text.ts';

const COMMIT = 'a'.repeat(40);

describe('the newest preview, read from its release page', () => {
  /** GitHub as it answers a download: one redirect to its file host. */
  const github = (location: string, seen: string[] = []): FetchPort => ({
    request: async url => {
      seen.push(String(url));
      return String(url) === previewTextUrl()
        ? new Response(null, { status: 302, headers: { location } })
        : new Response(`commit=${COMMIT}\nstamp=7\n`);
    },
  });

  test('is read through the one redirect GitHub gives, to its own file host and nowhere else', async () => {
    const seen: string[] = [];
    expect(await newestPreview(github('https://release-assets.githubusercontent.com/x?sig=1', seen), 'fyd/5')).toEqual({
      commit: COMMIT,
      stamp: 7,
    });
    expect(seen).toEqual([previewTextUrl(), 'https://release-assets.githubusercontent.com/x?sig=1']);
    for (const place of ['https://elsewhere.example/x', 'http://release-assets.githubusercontent.com/x', 'nonsense']) {
      const asked: string[] = [];
      expect(await newestPreview(github(place, asked), 'fyd/5')).toBeUndefined();
      expect(asked).toHaveLength(1);
    }
  });

  test('is not known when nobody answers', async () => {
    const down: FetchPort = { request: async () => Promise.reject(new Error('down')) };
    expect(await newestPreview(down, 'fyd/5')).toBeUndefined();
  });
});
