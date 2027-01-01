/**
 * WHAT THE PAGE HOLDS AND WHEN ITS BYTES CAME, as the browser itself counts it: the nodes, the listeners and the memory after what nobody needs was
 * thrown away, and every frame of the page's connections on the page's own clock. Nothing of a frame is read, only when it came and how long it was.
 */
import type { Page } from 'playwright-core';

interface Frame {
  readonly at: number;
  readonly bytes: number;
  readonly out: boolean;
}
export interface PageFacts {
  /** One line: what is held now, while another page is shown. */
  held(): Promise<string>;
  /** The way of an opening, from the press to the last words: asked, first bytes, all there, and what the page computed meanwhile. */
  way(pressedAt: number, wantedMs: number | null): Promise<string>;
  /** Forgets the frames so far and begins to count what is computed. */
  begin(): Promise<void>;
}

const COMPUTED = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration'] as const;

export const pageFacts = async (page: Page): Promise<PageFacts> => {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Performance.enable');
  await devtools.send('Network.enable');
  let frames: Frame[] = [];
  const note = (out: boolean) => (event: { timestamp: number; response: { payloadData: string } }) => {
    frames.push({ at: event.timestamp * 1000, bytes: event.response.payloadData.length, out });
  };
  devtools.on('Network.webSocketFrameSent', note(true));
  devtools.on('Network.webSocketFrameReceived', note(false));
  const metrics = async (): Promise<Record<string, number>> =>
    Object.fromEntries((await devtools.send('Performance.getMetrics')).metrics.map(each => [each.name, each.value]));
  let before: Record<string, number> = {};
  const MB = 1024 * 1024;
  return {
    held: async () => {
      await devtools.send('HeapProfiler.collectGarbage');
      const now = await metrics();
      return `nodes ${String(now.Nodes)} listeners ${String(now.JSEventListeners)} memory ${((now.JSHeapUsedSize ?? 0) / MB).toFixed(1)} MB`;
    },
    begin: async () => {
      frames = [];
      before = await metrics();
    },
    way: async (pressedAt, wantedMs) => {
      const now = await metrics();
      // The browser counts the frames on its own clock: the same moment read on both says how far they are apart.
      const apart = (now.Timestamp ?? 0) * 1000 - (await page.evaluate(() => performance.now()));
      const came = frames.map(each => ({ ...each, at: Math.round(each.at - apart - pressedAt) }));
      const asked = came.find(each => each.out && each.at >= -5);
      const inside = came.filter(each => !each.out && each.at >= (asked?.at ?? 0) && each.at <= (wantedMs ?? Number.POSITIVE_INFINITY));
      const sum = inside.reduce((all, each) => all + each.bytes, 0);
      const big = inside.filter(each => each.bytes > 2000);
      const spent = COMPUTED.map(name => `${name.replace('Duration', '').toLowerCase()} ${String(Math.round(((now[name] ?? 0) - (before[name] ?? 0)) * 1000))}`);
      return [
        `asked ${String(asked?.at ?? '-')}`,
        `first bytes ${String(inside[0]?.at ?? '-')}`,
        `first large ${String(big[0]?.at ?? '-')}`,
        `last large ${String(big.at(-1)?.at ?? '-')}`,
        `all there ${String(inside.at(-1)?.at ?? '-')}`,
        `${String(inside.length)} frames ${String(Math.round(sum / 1024))} KB`,
        ...spent,
      ].join(' | ');
    },
  };
};
