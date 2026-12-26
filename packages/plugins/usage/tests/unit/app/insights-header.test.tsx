/** The head of Insights in one row on a phone (`insights-header.tsx`): one row, the icon opens both, a choice counts, a mark says what is set. */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { InsightsHeader, viewOptionsName } from '../../../app/features/analytics/insights-header.tsx';

const pages = <div data-pages="">pages</div>;
const opened: Awaited<ReturnType<typeof mount>>[] = [];
const draw = async (width: number, zoneChoice = 'device') => {
  const chosen: string[] = [];
  const view = await mount(
    <InsightsHeader onChooseZone={choice => chosen.push(choice)} pages={pages} width={width} zoneChoice={zoneChoice} />,
  );
  opened.push(view);
  return { view, chosen };
};
const choose = (name: string): HTMLElement | undefined =>
  [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')].find(each => each.textContent === name);

afterEach(async () => {
  // Practical is the default: a test that chose Cool leaves it as it found it.
  await interact(() => choose('Practical')?.click());
  for (const view of opened.splice(0)) await view.unmount();
});

describe('the head of Insights', () => {
  it('is ONE row on a phone: the pages at the left, one button at the right, and the two options not drawn', async () => {
    const { view } = await draw(390);
    const head = view.container.querySelector('[data-insights-head]');
    expect(head?.getAttribute('data-insights-head')).toBe('narrow');
    expect(head?.querySelector('[data-pages]')).not.toBeNull();
    expect(head?.querySelectorAll('[data-view-options]')).toHaveLength(1);
    expect(head?.querySelector('[data-insights-time-zone]')).toBeNull();
    expect(head?.querySelector('[role="radiogroup"]')).toBeNull();
    // The title stays for a screen reader only.
    expect(head?.querySelector('h2')?.className).toContain('sr-only');
  });

  it('opens BOTH options behind the one button, and a choice counts', async () => {
    const { view } = await draw(390);
    await interact(() => view.container.querySelector<HTMLElement>('[data-view-options]')?.click());
    expect(document.body.querySelector('[data-insights-time-zone]')).not.toBeNull();
    expect(choose('Practical')).toBeDefined();
    await interact(() => choose('Cool')?.click());
    expect(choose('Cool')?.getAttribute('aria-checked')).toBe('true');
    // The button now says what is set.
    expect(view.container.querySelector('[data-view-options]')?.getAttribute('aria-label')).toBe('View options: Cool');
  });

  it('carries a mark and names what is set where Cool is chosen or the days are counted in another zone', async () => {
    expect(viewOptionsName(false, 'device')).toBe('View options');
    expect(viewOptionsName(true, 'device')).toBe('View options: Cool');
    expect(viewOptionsName(false, 'Asia/Tokyo')).toBe('View options: days in Tokyo');
    expect(viewOptionsName(true, 'America/New_York')).toBe('View options: Cool, days in New York');
    const plain = await draw(390);
    expect(plain.view.container.querySelector('[data-view-options-mark]')).toBeNull();
    const tokyo = await draw(390, 'Asia/Tokyo');
    expect(tokyo.view.container.querySelector('[data-view-options-mark]')).not.toBeNull();
    expect(tokyo.view.container.querySelector('[data-view-options]')?.getAttribute('aria-label')).toBe(
      'View options: days in Tokyo',
    );
  });

  it('is all in one row with no button where there is room, as before', async () => {
    const { view } = await draw(900);
    const head = view.container.querySelector('[data-insights-head]');
    expect(head?.getAttribute('data-insights-head')).toBe('wide');
    expect(head?.querySelector('[data-view-options]')).toBeNull();
    expect(head?.querySelector('[data-insights-time-zone]')).not.toBeNull();
    expect(head?.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(head?.querySelector('[data-pages]')).not.toBeNull();
    expect(head?.querySelector('h2')?.textContent).toBe('Insights');
  });
});
