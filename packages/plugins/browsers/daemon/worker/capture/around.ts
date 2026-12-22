import type { Page } from 'playwright-core';

/**
 * Runs a request that hands page content back, with its page's context inspected for sensitive fields before it and again after it, before
 * the answer leaves.
 *
 * A status (`location`) skips the first of the two: it reads no page content ahead of its own inspection (`snapshot` in `../main.ts`
 * inspects every listed page, and only then reads titles, addresses and icons). The last one stays for every request: a value typed while
 * the content was being read is known before the answer is masked, and a page that cannot be inspected withholds the answer.
 */
export async function inspectedAround<T>(
  capture: { inspect(pages: readonly Page[]): Promise<void> },
  page: Page,
  method: string,
  work: () => Promise<T>,
): Promise<T> {
  if (method !== 'location') await capture.inspect([page]);
  const result = await work();
  await capture.inspect([page]);
  return result;
}
