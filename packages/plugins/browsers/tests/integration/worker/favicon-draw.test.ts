import { describe, expect, it } from 'bun:test';
import { FAVICON_DRAW, FAVICON_DRAW_LIMIT_MS, drawSvgVia } from '../../../daemon/worker/adapters/favicon-draw.ts';

const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const png = (edge: number): string =>
  `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(edge), ...be32(edge), 8, 6, 0, 0, 0, 0, 0, 0, 0]).toString('base64')}`;

const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
const passthrough = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;

/** A page port that records each call and answers with what `answer` says (or never answers). */
function port(answer: (n: number) => Promise<unknown>) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    send: async (method: string, params: Readonly<Record<string, unknown>>) => {
      calls.push({ method, params: { ...params } });
      return await answer(calls.length);
    },
  };
}
const ok =
  (edge = 32) =>
  async () => ({ result: { value: { url: png(edge) } } });

describe('drawing an SVG icon in the page’s isolated world', () => {
  it('passes the bytes as a call argument, never in the source text, and reads back only a checked PNG', async () => {
    const page = port(ok());
    const reading = await drawSvgVia(page, passthrough, 7, 'L1', SVG);
    expect(reading.favicon).toBe(png(32));
    const [call] = page.calls;
    expect(call?.method).toBe('Runtime.callFunctionOn');
    expect(call?.params.executionContextId).toBe(7);
    expect(call?.params.functionDeclaration).toBe(FAVICON_DRAW);
    expect(call?.params.arguments).toEqual([
      { value: Buffer.from(SVG).toString('base64') },
      { value: FAVICON_DRAW_LIMIT_MS },
      { value: 32 },
    ]);
    expect(call?.params.awaitPromise).toBe(true);
    expect(call?.params.returnByValue).toBe(true);
    // The page-side function takes everything as an argument: no document write, no navigation, no network, no markup.
    for (const banned of [
      'innerHTML',
      'insertAdjacent',
      'document.write',
      'fetch(',
      'XMLHttpRequest',
      'location',
      'appendChild',
      'append(',
      '${',
    ])
      expect(FAVICON_DRAW).not.toContain(banned);
  });

  it('refuses what the page returns unless it is a 32 px PNG, and says why for a page that answers wrongly', async () => {
    expect(await drawSvgVia(port(ok(16)), passthrough, 1, 'L1', SVG)).toEqual({ faviconWhy: 'unavailable' });
    expect(
      await drawSvgVia(
        port(async () => ({ result: { value: { why: 'unsupported' } } })),
        passthrough,
        1,
        'L1',
        SVG,
      ),
    ).toEqual({
      faviconWhy: 'unsupported',
    });
    expect(
      await drawSvgVia(
        port(async () => ({ result: { value: '<svg/>' } })),
        passthrough,
        1,
        'L1',
        SVG,
      ),
    ).toEqual({
      faviconWhy: 'unavailable',
    });
    expect(
      await drawSvgVia(
        port(async () => ({ exceptionDetails: {}, result: { value: { url: png(32) } } })),
        passthrough,
        1,
        'L1',
        SVG,
      ),
    ).toEqual({
      faviconWhy: 'unavailable',
    });
    const refused = port(async () => {
      throw new Error('Cannot find context with specified id');
    });
    expect(await drawSvgVia(refused, passthrough, 1, 'L1', SVG)).toEqual({ faviconWhy: 'unavailable' });
  });

  it('asks once per SVG per document: an answer is remembered, a new document asks again', async () => {
    const page = port(ok());
    await drawSvgVia(page, passthrough, 1, 'L1', SVG);
    await drawSvgVia(page, passthrough, 2, 'L1', SVG);
    expect(page.calls).toHaveLength(1);
    await drawSvgVia(page, passthrough, 3, 'L2', SVG);
    expect(page.calls).toHaveLength(2);
    const failing = port(async () => ({ result: { value: { why: 'unavailable' } } }));
    await drawSvgVia(failing, passthrough, 1, 'L1', SVG);
    await drawSvgVia(failing, passthrough, 1, 'L1', SVG);
    expect(failing.calls).toHaveLength(1);
  });

  it('gives up at its own time limit, remembers that, and starts no second draw while the first is out', async () => {
    let release: (value: unknown) => void = () => undefined;
    const page = port(async n =>
      n === 1
        ? await new Promise(resolve => {
            release = resolve;
          })
        : await ok()(),
    );
    const timedOut: number[] = [];
    const limited = async <T>(ms: number, work: Promise<T>): Promise<T> => {
      timedOut.push(ms);
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('late')), 5)),
      ]);
    };
    const other = new TextEncoder().encode('<svg id="other"/>');
    expect(await drawSvgVia(page, limited, 1, 'L1', SVG)).toEqual({ faviconWhy: 'unavailable' });
    expect(timedOut[0]).toBeGreaterThanOrEqual(FAVICON_DRAW_LIMIT_MS);
    expect(timedOut[0]).toBeLessThanOrEqual(FAVICON_DRAW_LIMIT_MS + 500);
    // Still out: another SVG of the page is not drawn meanwhile, and that refusal is not remembered.
    expect(await drawSvgVia(page, limited, 1, 'L1', other)).toEqual({ faviconWhy: 'unavailable' });
    expect(page.calls).toHaveLength(1);
    release({ result: { value: { url: png(32) } } });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await drawSvgVia(page, limited, 1, 'L1', other)).favicon).toBe(png(32));
    expect(page.calls).toHaveLength(2);
  });
});

describe('what a document’s draws are remembered for', () => {
  it('keeps a few answers per document and then starts over, so a page cannot grow it', async () => {
    const page = port(ok());
    for (let n = 0; n < 12; n += 1)
      await drawSvgVia(page, passthrough, 1, 'L1', new TextEncoder().encode(`<svg id="${n}"/>`));
    expect(page.calls).toHaveLength(12);
    await drawSvgVia(page, passthrough, 1, 'L1', new TextEncoder().encode('<svg id="11"/>'));
    expect(page.calls).toHaveLength(12);
    await drawSvgVia(page, passthrough, 1, 'L1', new TextEncoder().encode('<svg id="0"/>'));
    expect(page.calls).toHaveLength(13);
  });
});
