import { describe, expect, it } from 'bun:test';
import { Button } from '../../../src/ui/primitives.tsx';
import { mount, must } from '../../support/dom.ts';

const buttonOf = (container: HTMLElement): HTMLButtonElement => must(container.querySelector('button'), 'the button');

describe('Button variants (Onboarding O2: one system, decision 9 renames)', () => {
  it.each([
    ['primary', 'primary'],
    ['secondary', null],
  ] as const)('%s names its role on the element', async (variant, attr) => {
    const view = await mount(<Button variant={variant}>Label</Button>);
    expect(buttonOf(view.container).getAttribute('data-variant')).toBe(attr);
    await view.unmount();
  });
});

describe('Button reason (rule 2: disabled says why)', () => {
  it('a disabled button with a reason shows the line and points aria-describedby at it', async () => {
    const view = await mount(
      <Button variant="primary" disabled reason="Tick at least one tool">
        Continue
      </Button>,
    );
    const button = buttonOf(view.container);
    const line = must(view.container.querySelector('.kt-btn-reason'), 'the reason line');
    expect(line.textContent).toBe('Tick at least one tool');
    expect(line.id).not.toBe('');
    expect(button.getAttribute('aria-describedby')).toBe(line.id);
    await view.unmount();
  });

  it("keeps the caller's own aria-describedby beside the reason", async () => {
    const view = await mount(
      <Button disabled reason="Why" aria-describedby="mine">
        Go
      </Button>,
    );
    const line = must(view.container.querySelector('.kt-btn-reason'), 'the reason line');
    expect(buttonOf(view.container).getAttribute('aria-describedby')).toBe(`mine ${line.id}`);
    await view.unmount();
  });

  it('an enabled button never shows a reason, and a busy one is working, not unavailable', async () => {
    const enabled = await mount(<Button reason="Why">Go</Button>);
    expect(enabled.container.querySelector('.kt-btn-reason')).toBeNull();
    expect(buttonOf(enabled.container).getAttribute('aria-describedby')).toBeNull();
    await enabled.unmount();
    const busy = await mount(
      <Button busy disabled reason="Why">
        Go
      </Button>,
    );
    expect(busy.container.querySelector('.kt-btn-reason')).toBeNull();
    await busy.unmount();
  });
});
