import { describe, expect, it } from 'bun:test';
import { DonutChart, type DonutSlice } from '../../../src/ui/donut-chart.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const slice = (key: string, value: number, text = `${String(value)} tokens`): DonutSlice => ({
  key,
  label: key.toUpperCase(),
  value,
  text,
});
const show = (slices: readonly DonutSlice[]) => (
  <DonutChart
    centre={{ value: 100, label: 'in total' }}
    format={value => `~${String(value)}`}
    slices={slices}
    title="Input"
  />
);
const rows = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-donut-row]')].map(row => row.textContent ?? '');

describe('DonutChart', () => {
  it('lists every part with its share, a part under 1% as <1%, and draws a ring only for non-zero parts', async () => {
    const view = await mount(show([slice('a', 995), slice('b', 4), slice('c', 0)]));
    expect(rows(view.container)).toEqual(['A995 tokens100%', 'B4 tokens<1%', 'C0 tokens0%']);
    expect(view.container.querySelectorAll('[data-slice]')).toHaveLength(2);
    expect(view.container.querySelector('svg')?.closest('[aria-hidden="true"]')).not.toBeNull();
    await view.unmount();
  });

  it('draws one part of 100% as a whole ring', async () => {
    const view = await mount(show([slice('a', 5), slice('b', 0)]));
    const ring = must(view.container.querySelector('[data-slice="a"]'), 'the ring').getAttribute('stroke-dasharray');
    const [drawn, gap] = (ring ?? '').split(' ').map(Number);
    expect(drawn).toBeGreaterThan(250);
    expect(gap).toBeCloseTo(0, 5);
    await view.unmount();
  });

  it('says so, with no ring, when every part is zero', async () => {
    const view = await mount(show([slice('a', 0), slice('b', 0)]));
    expect(view.container.querySelector('svg')).toBeNull();
    expect(view.container.textContent).toContain('Every part is zero');
    expect(rows(view.container)).toHaveLength(2);
    await view.unmount();
  });

  it('puts a focused part in the middle and the total back when focus leaves', async () => {
    const view = await mount(show([slice('a', 60, '~60 tokens'), slice('b', 40)]));
    const middle = () => view.container.querySelector('[data-donut-centre]')?.textContent;
    expect(middle()).toBe('~100in total');
    const row = must(view.container.querySelector('[data-donut-row="a"]'), 'a row');
    await interact(() => row.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    expect(middle()).toBe('~60 tokensA');
    expect(view.container.querySelector('[data-slice="b"]')?.getAttribute('style')).toContain('opacity: 0.35');
    await interact(() => row.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(middle()).toBe('~100in total');
    await view.unmount();
  });

  it('lights a part under a mouse, ignores a passing touch and keeps a tapped part lit', async () => {
    const view = await mount(show([slice('a', 60, '~60 tokens'), slice('b', 40)]));
    const middle = () => view.container.querySelector('[data-donut-centre]')?.textContent;
    const row = must(view.container.querySelector('[data-donut-row="a"]'), 'a row');
    const point = (type: string, pointerType: string) =>
      interact(() => row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })));
    await point('pointerover', 'touch');
    expect(middle()).toBe('~100in total');
    await point('pointerover', 'mouse');
    expect(middle()).toBe('~60 tokensA');
    await point('pointerout', 'mouse');
    expect(middle()).toBe('~100in total');
    await interact(() => (row as HTMLElement).click());
    expect(middle()).toBe('~60 tokensA');
    await view.unmount();
  });

  it('lists the total, lets a slice be reached, and clears a lit row on a second tap', async () => {
    const view = await mount(show([slice('a', 60, '~60 tokens'), slice('b', 40)]));
    expect(view.container.querySelector('[data-donut-total]')?.textContent).toContain('~100');
    expect(view.container.querySelector('[data-donut-centre]')?.className).toContain('pointer-events-none');
    const middle = () => view.container.querySelector('[data-donut-centre]')?.textContent;
    const row = must(view.container.querySelector('[data-donut-row="a"]'), 'a row');
    const tap = async () => {
      await interact(() => row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })));
      await interact(() => (row as HTMLElement).click());
    };
    await tap();
    expect(middle()).toBe('~60 tokensA');
    await tap();
    expect(middle()).toBe('~100in total');
    await view.unmount();
  });
});
