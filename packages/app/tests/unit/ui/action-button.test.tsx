import { describe, expect, it } from 'bun:test';
import { ActionButton } from '../../../src/ui/action-button.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const buttonOf = (container: HTMLElement): HTMLButtonElement => must(container.querySelector('button'), 'the button');
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const gate = (): { promise: Promise<void>; open: () => void; fail: (reason: unknown) => void } => {
  let open = (): void => undefined;
  let fail = (_reason: unknown): void => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
};

describe('ActionButton (B5-24: every waiting action shows it on its own control)', () => {
  it('is aria-disabled and aria-busy the moment it is pressed, shows the spinner only after the delay, and frees itself after', async () => {
    const held = gate();
    let presses = 0;
    const view = await mount(
      <ActionButton
        icon={<svg data-icon="" />}
        spinnerAfterMs={40}
        onAction={() => {
          presses += 1;
          return held.promise;
        }}
      >
        Save
      </ActionButton>,
    );
    const button = buttonOf(view.container);
    expect(button.disabled).toBe(false);
    await interact(() => button.click());
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    // Instant actions never flicker: no spinner yet, the icon is still there.
    expect(button.querySelector('[data-spinner]')).toBeNull();
    expect(button.querySelector('[data-icon]')).not.toBeNull();
    await interact(() => wait(80));
    expect(button.querySelectorAll('[data-spinner]')).toHaveLength(1);
    expect(button.querySelector('[data-icon]')).toBeNull();
    expect(button.textContent).toBe('Save');
    // A second press while it works does nothing.
    await interact(() => button.click());
    expect(presses).toBe(1);
    await interact(async () => {
      held.open();
      await held.promise;
    });
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.querySelector('[data-spinner]')).toBeNull();
    expect(button.querySelector('[data-icon]')).not.toBeNull();
    await view.unmount();
  });

  it('an action that answers at once never draws a spinner', async () => {
    const view = await mount(<ActionButton onAction={() => undefined}>Go</ActionButton>);
    const button = buttonOf(view.container);
    await interact(() => button.click());
    await interact(() => wait(200));
    expect(button.querySelector('[data-spinner]')).toBeNull();
    expect(button.disabled).toBe(false);
    await view.unmount();
  });

  it('shows a short error beside the button when the action fails, and frees the button', async () => {
    const view = await mount(
      <ActionButton
        onAction={() => {
          throw new Error('The machine said no');
        }}
      >
        Start
      </ActionButton>,
    );
    await interact(() => buttonOf(view.container).click());
    const alert = must(view.container.querySelector('[role="alert"]'), 'the error');
    expect(alert.textContent).toBe('The machine said no');
    expect(buttonOf(view.container).disabled).toBe(false);
    await view.unmount();
  });

  it('a rejected promise is caught too, and the next press clears the old error', async () => {
    let attempt = 0;
    const view = await mount(
      <ActionButton
        onAction={async () => {
          attempt += 1;
          if (attempt === 1) throw new Error('first try failed');
        }}
      >
        Go
      </ActionButton>,
    );
    await interact(() => buttonOf(view.container).click());
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('first try failed');
    await interact(() => buttonOf(view.container).click());
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  it('doneLabel shows a check and the done word for a moment after a success (a copy)', async () => {
    const view = await mount(
      <ActionButton icon={<svg data-icon="" />} doneLabel="Copied" onAction={async () => undefined}>
        Copy
      </ActionButton>,
    );
    const button = buttonOf(view.container);
    expect(button.textContent).toBe('Copy');
    await interact(() => button.click());
    expect(button.textContent).toBe('Copied');
    expect(button.querySelector('[data-icon]')).toBeNull();
    // The word that is not showing is kept as a ghost, so the button keeps its width.
    expect(button.querySelector('.kt-btn__label')?.getAttribute('data-ghost')).toBe('Copy');
    await view.unmount();
  });

  it('a busy button keeps keyboard focus (it is never `disabled`)', async () => {
    const held = gate();
    const view = await mount(
      <ActionButton spinnerAfterMs={0} onAction={() => held.promise}>
        Go
      </ActionButton>,
    );
    const button = buttonOf(view.container);
    button.focus();
    await interact(() => button.click());
    await interact(() => wait(30));
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(button);
    await interact(async () => {
      held.open();
      await held.promise;
    });
    await view.unmount();
  });

  it('a button that is disabled by its caller stays disabled', async () => {
    const view = await mount(
      <ActionButton disabled onAction={() => undefined}>
        Go
      </ActionButton>,
    );
    expect(buttonOf(view.container).disabled).toBe(true);
    await view.unmount();
  });
});
