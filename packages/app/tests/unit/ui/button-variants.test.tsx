import { describe, expect, it } from 'bun:test';
import { Button } from '../../../src/ui/primitives.tsx';
import { mount, must } from '../../support/dom.ts';

const buttonOf = (container: HTMLElement): HTMLButtonElement => must(container.querySelector('button'), 'the button');

describe('Button variants (Onboarding O2: one system, decision 9 renames)', () => {
  it('secondary is the bare default: no data-variant', async () => {
    const view = await mount(<Button>Show command</Button>);
    expect(buttonOf(view.container).getAttribute('data-variant')).toBeNull();
    await view.unmount();
  });

  it.each([
    ['primary', 'primary'],
    ['secondary', null],
    ['quiet', 'quiet'],
    ['destructive', 'destructive'],
    ['destructive-quiet', 'destructive-quiet'],
  ] as const)('%s names its role on the element', async (variant, attr) => {
    const view = await mount(<Button variant={variant}>Label</Button>);
    expect(buttonOf(view.container).getAttribute('data-variant')).toBe(attr);
    await view.unmount();
  });

  it.each([
    ['outline', null],
    ['ghost', 'ghost'],
    ['danger', 'danger'],
  ] as const)(
    'the old name %s still renders under its own name (the stylesheets draw it as its new twin until O9)',
    async (variant, attr) => {
      const view = await mount(<Button variant={variant}>Label</Button>);
      expect(buttonOf(view.container).getAttribute('data-variant')).toBe(attr);
      await view.unmount();
    },
  );

  it('size lg adds kt-btn--lg, sm adds kt-btn--sm, md adds nothing', async () => {
    const lg = await mount(<Button size="lg">A</Button>);
    expect(buttonOf(lg.container).className).toContain('kt-btn--lg');
    await lg.unmount();
    const sm = await mount(<Button size="sm">A</Button>);
    expect(buttonOf(sm.container).className).toContain('kt-btn--sm');
    await sm.unmount();
    const md = await mount(<Button>A</Button>);
    expect(buttonOf(md.container).className).toBe('kt-btn');
    await md.unmount();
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
