import { describe, expect, it } from 'bun:test';
import { RadarChart, type RadarItem } from '../../../src/ui/radar-chart.tsx';
import { mount, must } from '../../support/dom.ts';

const AXES = ['one', 'two', 'three'].map(key => ({ key, label: `Axis ${key}`, max: 10, maxText: `${key}-max` }));
const item = (key: string, values: (number | null)[]): RadarItem => ({
  key,
  label: key,
  tone: 'var(--viz-1)',
  values,
  texts: values.map(value => (value === null ? 'unknown' : `${String(value)}x`)),
});

describe('RadarChart', () => {
  it('never draws an unknown value as 0: the outline breaks and the table says unknown', async () => {
    const ring = { label: 'median', values: [5, 5, 5], texts: ['1x', '1x', '1x'] };
    const view = await mount(<RadarChart axes={AXES} items={[item('a', [5, null, 10])]} ring={ring} title="T" />);
    const path = must(view.container.querySelector('[data-radar-shape="a"]'), 'the shape').getAttribute('d') ?? '';
    // An open outline, and no point at the centre where a 0 would sit.
    expect(path).not.toContain('Z');
    expect(path).not.toContain('150,118');
    expect(view.container.querySelector('tbody')?.textContent).toContain('unknown');
    await view.unmount();
  });

  it('closes the shape when everything is known, draws the ring dashed and states each axis outer value', async () => {
    const ring = { label: 'median', values: [5, 5, 5], texts: ['1x', '1x', '1x'] };
    const view = await mount(<RadarChart axes={AXES} items={[item('a', [1, 2, 3])]} ring={ring} title="T" />);
    expect(view.container.querySelector('[data-radar-shape="a"]')?.getAttribute('d')).toContain('Z');
    expect(view.container.querySelector('[stroke-dasharray]')).not.toBeNull();
    const text = view.container.querySelector('table')?.textContent ?? '';
    for (const word of ['one-max', 'two-max', 'three-max', 'median']) expect(text).toContain(word);
    await view.unmount();
  });

  it('draws only the table and a sentence under three usable axes', async () => {
    const view = await mount(<RadarChart axes={AXES} items={[item('a', [1, null, null])]} title="T" />);
    expect(view.container.querySelector('svg')).toBeNull();
    expect(view.container.querySelector('table')).not.toBeNull();
    expect(view.container.textContent).toContain('not enough known measures');
    await view.unmount();
  });

  it('draws at most three items', async () => {
    const items = ['a', 'b', 'c', 'd'].map(key => item(key, [1, 2, 3]));
    const view = await mount(<RadarChart axes={AXES} items={items} title="T" />);
    expect(view.container.querySelectorAll('[data-radar-shape]')).toHaveLength(3);
    await view.unmount();
  });
});
