import type { BrowserAutomation, BrowserPageActed } from '../../daemon/pages/automation.ts';

/** A new page at this address, opened as the daemon opens one: blank first, then sent there. */
export async function openAt(
  driver: Pick<BrowserAutomation, 'newPage' | 'navigate'>,
  url: string,
  options: Parameters<BrowserAutomation['newPage']>[0] = {},
): Promise<BrowserPageActed> {
  return await driver.navigate((await driver.newPage(options)).actedPageId, url);
}
