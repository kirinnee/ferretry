import type { FetchPort } from '@ferretry/kernel/contract';
import { readCappedText } from '@ferretry/std';
import { parsePreviewText, PREVIEW_ASSET_HOST, type PreviewBuild, previewTextUrl } from '../../contract/index.ts';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 4 * 1024;

/**
 * The newest preview, by `preview.txt` on its release page: read past every cache, never throws, `undefined` when it is not known.
 * GitHub answers a download with ONE redirect to its file host; `kernel.fetch` follows none, so that one is taken by hand, and only
 * to that host.
 */
export async function newestPreview(network: FetchPort, userAgent: string): Promise<PreviewBuild | undefined> {
  const init: RequestInit = {
    cache: 'no-store',
    headers: { 'user-agent': userAgent },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  try {
    let response = await network.request(previewTextUrl(), init);
    if (response.status === 302) {
      const next = URL.parse(response.headers.get('location') ?? '');
      await response.body?.cancel().catch(() => undefined);
      if (next?.protocol !== 'https:' || next.host !== PREVIEW_ASSET_HOST) return undefined;
      response = await network.request(next, init);
    }
    const text = response.ok ? await readCappedText(response, MAX_BYTES) : undefined;
    return text === undefined ? undefined : parsePreviewText(text);
  } catch {
    return undefined;
  }
}
