import { afterEach, describe, expect, it } from 'bun:test';
import type { PackRow } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockUi } from '../../support/ui-doubles.tsx';

mockUi();
const { HelperList, HelpersPack, helperItems } = await import('../../../../app/components/helpers.tsx');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const row = (id: string, overrides: Partial<PackRow> = {}): PackRow => ({
  id,
  name: id,
  parent: 'lead',
  depth: 1,
  model: 'claude-opus-5-5',
  state: 'running',
  ferretState: 'working',
  ...overrides,
});

const pack = [
  row('k1', { name: 'nadia' }),
  row('k2', { state: 'needs-you' }),
  row('k3', { name: 'tomi', state: 'ended', ferretState: 'stopped' }),
];

describe('the lead’s panel of helpers', () => {
  it('shows the active ones, keeps the finished behind a toggle, and says when none are active', async () => {
    view = await mount(<HelpersPack rows={pack} />);
    expect(view.container.querySelectorAll('[data-helper]').length).toBe(2);
    expect(view.container.querySelector('[data-helper-finished-toggle]')?.textContent).toBe('Show finished (1)');
    await view.render(<HelpersPack rows={pack.slice(0, 2)} />);
    expect(view.container.querySelector('[data-helper-finished-toggle]')).toBeNull();
    await view.render(<HelpersPack rows={pack.slice(2)} />);
    expect(view.container.querySelector('[data-helpers-empty="finished"]')).not.toBeNull();
  });
});

describe('the helper list', () => {
  it('rows carry a reason when there is one', async () => {
    const waiting = row('k9', {
      state: 'needs-you',
      last: { at: '2026-10-20T00:00:00.000Z' as never, source: 'note', text: 'Which branch?' },
    });
    view = await mount(<HelperList items={helperItems([waiting])} />);
    expect(view.container.querySelector('.fy-helper-reason')?.textContent).toBe(' — Which branch?');
  });
});

describe('what the page is when it is empty', () => {
  it('says what helpers are, what a row shows and how one comes to be', async () => {
    view = await mount(<HelpersPack rows={[]} />);
    const empty = view.container.querySelector('[data-helpers-empty="none"]');
    expect(empty?.textContent).toContain('Helpers are ferrets this ferret starts for parts of its work');
    expect(empty?.textContent).toContain('its name, how it is doing and its model');
    expect(empty?.textContent).toContain('Pack mode, in its Modes menu, must be on');
    expect(view.container.textContent).not.toContain('None active');
    // It never says the switch is off: the machine cannot read one ferret's switch.
    expect(empty?.textContent).not.toMatch(/\b(is|are) off\b/u);
  });
  it('with only finished helpers says none are working, and keeps them one press away', async () => {
    view = await mount(<HelpersPack rows={pack.slice(2)} />);
    expect(view.container.querySelector('[data-helpers-empty="finished"]')?.textContent).toBe('None working now');
    expect(view.container.querySelector('[data-helpers-empty="none"]')).toBeNull();
    expect(view.container.querySelector('[data-helper-finished-toggle]')?.textContent).toBe('Show finished (1)');
  });
  it('is not shown while a helper is working', async () => {
    view = await mount(<HelpersPack rows={pack} />);
    expect(view.container.querySelector('[data-helpers-empty]')).toBeNull();
  });
});
