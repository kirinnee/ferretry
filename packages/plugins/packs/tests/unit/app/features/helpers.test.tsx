import { afterEach, describe, expect, it } from 'bun:test';
import type { PackRow } from '../../../../contract/index.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { mockUi } from '../../support/ui-doubles.tsx';

mockUi();
const { HelperStateLabel } = await import('../../../../app/components/helpers.tsx');
const { helperState } = await import('../../../../app/lib/helper-state.ts');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const row = (overrides: Partial<PackRow>): PackRow => ({
  id: 'k9',
  name: 'k9',
  parent: 'lead',
  depth: 1,
  model: 'claude-opus-5-5',
  state: 'running',
  ferretState: 'working',
  ...overrides,
});

describe('the helper state label', () => {
  it('carries a reason when there is one', async () => {
    const waiting = row({
      state: 'needs-you',
      last: { at: '2026-10-20T00:00:00.000Z' as never, source: 'note', text: 'Which branch?' },
    });
    view = await mount(<HelperStateLabel reading={helperState(waiting)} />);
    expect(view.container.querySelector('.fy-helper-reason')?.textContent).toBe(' — Which branch?');
    expect(view.container.textContent).toContain('Needs you');
  });
});
