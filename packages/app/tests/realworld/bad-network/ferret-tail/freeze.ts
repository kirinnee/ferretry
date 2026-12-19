/**
 * A PAGE FROZEN, as iOS suspends a backgrounded one: no script, no timer, no animation frame runs until it thaws. Chromium
 * does it on request over the DevTools protocol; the rig sleeps for the window and wakes the page. A seam, so a test can fire it.
 */
export interface Cdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export const freezePage = async (cdp: Cdp, ms: number, sleep: (ms: number) => Promise<void>): Promise<void> => {
  await cdp.send('Page.enable');
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  try {
    await sleep(ms);
  } finally {
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  }
};
