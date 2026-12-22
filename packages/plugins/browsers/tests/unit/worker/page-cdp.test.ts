import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { drawSvgVia } from '../../../daemon/worker/adapters/favicon-draw.ts';
import { cdpOf } from '../../../daemon/worker/adapters/page-cdp.ts';

const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const PNG32 = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(32), ...be32(32), 8, 6, 0, 0, 0, 0, 0, 0, 0]).toString('base64')}`;

/** A page whose DevTools session records what was sent over it. */
function fakePage() {
  const sent: string[] = [];
  const session = {
    send: async (method: string) => {
      sent.push(method);
      return { result: { value: { url: PNG32 } } };
    },
  };
  const page = { context: () => ({ newCDPSession: async () => session }) } as unknown as Page;
  return { page, sent };
}

describe('the port a page answers DevTools acts with', () => {
  it('is one object per page, so state kept beside it (the icon draw’s memory) carries from one look to the next', async () => {
    const { page } = fakePage();
    const first = await cdpOf(page);
    expect(await cdpOf(page)).toBe(first);
    expect(await cdpOf(fakePage().page)).not.toBe(first);
  });

  it('makes a page’s SVG draw once across looks, each of which asks cdpOf again (as the worker does)', async () => {
    const { page, sent } = fakePage();
    const wait = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (let look = 0; look < 3; look += 1)
      expect((await drawSvgVia(await cdpOf(page), wait, look, 'L1', svg)).favicon).toBe(PNG32);
    expect(sent.filter(method => method === 'Runtime.callFunctionOn')).toHaveLength(1);
  });
});
