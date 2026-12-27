import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusPlans, type StatusKindView } from '../../../src/ui/status-view.tsx';

const kind = (over: Partial<StatusKindView>): StatusKindView => ({
  id: 'claude',
  label: 'Claude',
  percent: 25,
  leftOut: [],
  ...over,
});
const at = (markup: string, needle: string): number => {
  const index = markup.indexOf(needle);
  expect(index, `${needle} is drawn`).toBeGreaterThanOrEqual(0);
  return index;
};

/** The row is a grid of name, bar and number filled in the ORDER OF THE CODE: the (i) belongs to the name, the line comes last. */
describe('a plan row of Status', () => {
  it('puts the (i) inside the name and the grey line after the bar and the number (weighed)', () => {
    const markup = renderToStaticMarkup(
      <StatusPlans kinds={[kind({ how: { words: 'Weighed by plan size: Ultra 10, Pro 1.', onPage: false } })]} />,
    );
    expect(at(markup, 'data-status-info')).toBeLessThan(at(markup, 'fy-status__track'));
    expect(at(markup, 'fy-status__plan-name')).toBeLessThan(at(markup, 'data-status-info'));
    expect(at(markup, 'data-status-info')).toBeLessThan(at(markup, '</span><div'));
    expect(at(markup, 'fy-status__track')).toBeLessThan(at(markup, 'fy-status__plan-num'));
    expect(at(markup, 'fy-status__plan-num')).toBeLessThan(at(markup, 'data-status-how'));
    expect(markup).toContain('hidden=""');
  });
  it('draws the line of a plan that is not known on the page itself, last, with no (i)', () => {
    const markup = renderToStaticMarkup(
      <StatusPlans
        kinds={[kind({ how: { words: 'Counted as equal: the plan of small is not known.', onPage: true } })]}
      />,
    );
    expect(markup).not.toContain('data-status-info');
    expect(markup).not.toContain('hidden=""');
    expect(at(markup, 'fy-status__plan-num')).toBeLessThan(at(markup, 'data-status-how="page"'));
    expect(markup.endsWith('</p></li></ul></section>')).toBe(true);
  });
  it('a maker with nothing to explain has no line and no (i)', () => {
    const markup = renderToStaticMarkup(<StatusPlans kinds={[kind({})]} />);
    expect(markup).not.toContain('data-status-how');
    expect(markup).not.toContain('data-status-info');
  });
});
