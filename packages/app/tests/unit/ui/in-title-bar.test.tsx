import { afterEach, describe, expect, it } from 'bun:test';
import { type Mounted, mount } from '../../support/dom.ts';
import { InTitleBar } from '../../../src/ui/in-title-bar.tsx';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('InTitleBar', () => {
  it('draws its children in the phone title bar back slot when the bar is there', async () => {
    view = await mount(
      <>
        <span data-slot="phone-title-back" />
        <InTitleBar fallback={<p>fallback</p>}>
          <p>in the bar</p>
        </InTitleBar>
      </>,
    );
    expect(view.container.querySelector('[data-slot="phone-title-back"]')?.textContent).toBe('in the bar');
    expect(view.container.textContent).not.toContain('fallback');
  });

  it('draws nothing where there is no bar, or the fallback where one is given', async () => {
    view = await mount(
      <InTitleBar>
        <p>in the bar</p>
      </InTitleBar>,
    );
    expect(view.container.textContent).toBe('');
    await view.unmount();
    view = await mount(
      <InTitleBar fallback={<p>fallback</p>}>
        <p>in the bar</p>
      </InTitleBar>,
    );
    expect(view.container.textContent).toBe('fallback');
  });
});
