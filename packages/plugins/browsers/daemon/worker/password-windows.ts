import type { CDPSession, Page } from 'playwright-core';
import { OriginFence, type FenceSession } from './origin-fence.ts';

/** The password window's origin fence, installed before navigation and checked before every later action. */
export class PasswordWindows {
  private readonly fences = new WeakMap<Page, OriginFence>();

  constructor(private readonly session: (page: Page) => Promise<CDPSession>) {}

  check(page: Page): void {
    this.fences.get(page)?.check();
  }

  async open<T>(
    page: Page,
    params: Readonly<Record<string, unknown>>,
    prepare: () => Promise<void>,
    acted: () => Promise<T>,
  ): Promise<T> {
    try {
      if (params.boundOrigin !== undefined) {
        if (params.incognito !== true || params.secureContext !== undefined || typeof params.boundOrigin !== 'string')
          throw new Error('A password window requires its own fresh context.');
        const fence = new OriginFence(params.boundOrigin);
        this.fences.set(page, fence);
        await fence.install((await this.session(page)) as unknown as FenceSession, page);
      }
      await prepare();
      this.check(page);
      return await acted();
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  }
}
