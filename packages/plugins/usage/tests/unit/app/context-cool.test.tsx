import { describe, expect, it } from 'bun:test';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { interact, mount } from '@ferretry/app/testing';
import { ContextPanel } from '../../../app/features/context/context-panel.tsx';
import type { ContextAnalysis } from '../../../contract/index.ts';
import { fakeClient } from './support/client.ts';
import { contextAnalysis, IDS } from './support/context-analysis.ts';
import { mountOpened, startClosed } from './support/folds.ts';

startClosed();

const ROUTE = 'GET /v1/ferrets/:ferretId/context';

/** Opens the page in Practical, hands over `cool()` to switch, and always leaves the device on Practical again. */
const withPage = async (
  analysis: ContextAnalysis,
  run: (page: { container: HTMLElement; cool: () => Promise<void> }) => Promise<void>,
) => {
  const view = await mountOpened(<ContextPanel client={fakeClient({ [ROUTE]: () => analysis })} subject={IDS.mara} />);
  const choose = (segment: string) =>
    interact(() => (view.container.querySelector(`[data-segment="${segment}"]`) as HTMLElement).click());
  try {
    await run({ container: view.container, cool: () => choose('cool') });
  } finally {
    await choose('practical');
    await view.unmount();
  }
};

const section = (container: HTMLElement, mark: string): HTMLElement =>
  container.querySelector(`[data-context-${mark}]`) as HTMLElement;
const figures = (node: HTMLElement): Set<string> => new Set(node.textContent?.match(/[~$<]?\d[\d.,]*[kM%]?/g));
const buttons = (container: HTMLElement, name: string): HTMLElement[] =>
  [...container.querySelectorAll<HTMLElement>('button')].filter(button => button.textContent === name);

describe('usage#0 Context panel, Cool', () => {
  it('keeps every figure of a section that Practical shows, and says unpriced and not recorded in words', async () => {
    await withPage(contextAnalysis(), async page => {
      const marks = ['sources', 'compare', 'fixed', 'subferrets'];
      const before = marks.map(mark => figures(section(page.container, mark)));
      await page.cool();
      expect(page.container.querySelector('[data-donut]')).not.toBeNull();
      expect(page.container.querySelector('[data-radar]')).not.toBeNull();
      expect(page.container.querySelector('[data-link-graph]')).not.toBeNull();
      marks.forEach((mark, index) => {
        const after = figures(section(page.container, mark));
        // The 100% of the billed-input total row is the whole ring.
        for (const figure of before[index] ?? []) if (figure !== '100%') expect(after).toContain(figure);
      });
      const graph = section(page.container, 'subferrets').textContent ?? '';
      expect(graph).toContain('unpriced');
      expect(graph).toContain('no cost here');
      expect(section(page.container, 'fixed').textContent).toContain('not recorded');
    });
  });

  it('fills under the line of the only ferret, and under none when several are drawn and none is chosen', async () => {
    const base = contextAnalysis();
    const filled = (container: HTMLElement) =>
      container.querySelectorAll('[data-context-chart] path[fill-opacity]').length;
    await withPage(base, async page => {
      await page.cool();
      expect(filled(page.container)).toBe(0);
    });
    await withPage({ ...base, growth: { ...base.growth, series: base.growth.series.slice(0, 1) } }, async page => {
      await page.cool();
      expect(filled(page.container)).toBe(1);
    });
  });

  it('turns the cache hit round and leaves a figure it cannot compare unknown', async () => {
    const base = contextAnalysis();
    const analysis = {
      ...base,
      compare: {
        status: 'ok' as const,
        packs: 9,
        metrics: [
          { key: 'inPerTurn' as const, thisPack: null, p25: 1, median: 0, p75: 2 },
          { key: 'cacheHitPercent' as const, thisPack: 91.4, p25: 84, median: 88, p75: 92 },
          { key: 'costPerTurnUsdMicros' as const, thisPack: 670_000, p25: 380_000, median: 480_000, p75: 590_000 },
        ],
      },
    };
    await withPage(analysis, async page => {
      await page.cool();
      const radar = page.container.querySelector('[data-radar]')?.textContent ?? '';
      expect(radar).toContain('not known');
      expect(radar).toContain('no multiple (the median is 0)');
      // (100 - 91.4) / (100 - 88) = 0.7x: further out is only ever worse.
      expect(radar).toContain('0.7x');
    });
  });

  it('rings the five largest fixed parts, the rest as one, and only when the launch recorded them', async () => {
    const base = contextAnalysis();
    const rows = Array.from({ length: 7 }, (_, n) => ({
      kind: 'mcp' as const,
      name: `server-${String(n)}`,
      size: { tokens: 1_000 * (n + 1), estimated: true as const },
      use: 'used' as const,
      calls: 1,
    }));
    await withPage({ ...base, fixedLoad: { ...base.fixedLoad, rows } }, async page => {
      await page.cool();
      const ring = section(page.container, 'fixed').querySelector('[data-donut]')?.textContent ?? '';
      expect(ring).toContain('Other parts (2)');
      expect(ring).toContain('System prompt and built-in tools');
      expect(ring).toContain('~49.2k');
    });
    const none = { ...base.fixedLoad, record: { status: 'none' as const, why: 'No launch record' } };
    await withPage({ ...base, fixedLoad: none }, async page => {
      await page.cool();
      expect(section(page.container, 'fixed').querySelector('[data-donut]')).toBeNull();
    });
  });

  it('picks up to three sub-ferrets to compare and refuses a fourth in words', async () => {
    const base = contextAnalysis();
    const ids = ['f-a', 'f-b', 'f-c', 'f-d'].map(id => FerretIdSchema.parse(id));
    const subFerrets = ids.map((ferret, n) => ({
      ferret,
      name: `kid-${String(n)}`,
      parent: IDS.mara,
      brief: null,
      result: null,
      turns: n + 1,
      costUsdMicros: (n + 1) * 100_000,
      peak: 10_000,
    }));
    await withPage({ ...base, subFerrets, subFerretsTotal: 4 }, async page => {
      await page.cool();
      const drawn = () => section(page.container, 'subferrets').querySelectorAll('[data-radar-shape]').length;
      expect(drawn()).toBe(3);
      const strokes = [...section(page.container, 'subferrets').querySelectorAll('[data-radar-shape]')].map(shape =>
        shape.getAttribute('stroke'),
      );
      // None of these has a growth curve, and they must still be told apart.
      expect(new Set(strokes).size).toBe(3);
      await interact(() => buttons(page.container, 'kid-0')[0]?.click());
      expect(drawn()).toBe(3);
      expect(page.container.textContent).toContain('Only 3 can be compared at once');
      await interact(() => buttons(page.container, 'kid-1')[0]?.click());
      await interact(() => buttons(page.container, 'kid-0')[0]?.click());
      expect(drawn()).toBe(3);
      expect(buttons(page.container, 'kid-0')[0]?.getAttribute('aria-pressed')).toBe('true');
    });
  });

  it('draws the line of a lead the list left out, and says how many more are not drawn', async () => {
    const base = contextAnalysis();
    const lead = FerretIdSchema.parse('f-lead');
    const kid = FerretIdSchema.parse('f-kid');
    const members = [
      ...base.members,
      { id: lead, parent: IDS.mara, name: 'lead', harness: 'claude-code', status: 'read' as const, turns: 1, calls: 1 },
    ];
    const subFerrets = [
      { ferret: kid, name: 'kid', parent: lead, brief: null, result: null, turns: 1, costUsdMicros: 5, peak: null },
    ];
    await withPage({ ...base, members, subFerrets, subFerretsTotal: 30 }, async page => {
      await page.cool();
      const graph = section(page.container, 'subferrets').textContent ?? '';
      expect(graph).toContain('lead: no cost here, started by mara');
      expect(graph).toContain('kid: $0.000, started by lead');
      expect(graph).toContain('28 more are not drawn');
    });
  });

  it('says unsized fixed-load parts are counted inside the harness part, not left out of the ring', async () => {
    const base = contextAnalysis();
    const skills = ['a', 'b', 'c'].map(name => ({
      kind: 'skill' as const,
      name,
      size: null,
      use: 'unknown' as const,
      calls: null,
    }));
    await withPage({ ...base, fixedLoad: { ...base.fixedLoad, rows: skills } }, async page => {
      await page.cool();
      const note = section(page.container, 'fixed').textContent ?? '';
      expect(note).toContain('counted inside');
      expect(note).not.toContain('not in the ring');
    });
  });

  it("draws the shapes of the picks that are known even when a third is not, in each one's own colour", async () => {
    const base = contextAnalysis();
    const kid = {
      ferret: FerretIdSchema.parse('f-kid'),
      name: 'kid',
      parent: IDS.mara,
      brief: null,
      result: null,
      turns: 3,
      costUsdMicros: 2_000_000,
      peak: 9_000,
    };
    await withPage({ ...base, subFerrets: [...base.subFerrets, kid], subFerretsTotal: 3 }, async page => {
      await page.cool();
      const part = section(page.container, 'subferrets');
      // ines knows only her turns; kid and tobi know three or more, so the shape is still drawn.
      expect(part.querySelectorAll('[data-radar-shape]')).toHaveLength(3);
      const stroke = part.querySelector('[data-radar-shape="f-tobi"]')?.getAttribute('stroke') ?? '';
      const swatches = [...part.querySelectorAll('[style*="background"]')].map(el => el.getAttribute('style') ?? '');
      // tobi's colour in the table, the picks and the shape is one colour.
      expect(swatches.filter(style => style.includes(stroke)).length).toBeGreaterThanOrEqual(2);
    });
  });
});
