import { describe, expect, it } from 'bun:test';
import { SignInCode } from '../../../src/ui/one-code.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const LINK = 'https://claude.example.test/authorize?code=true&state=mine';
const WHOLE = 'abc123#mine';
const OLD_CODE = 'abc123#before';

/** A machine whose answer arrives when the test says so. */
function machine() {
  const sent: string[] = [];
  let settle: () => void = () => undefined;
  const send = (value: string): Promise<void> => {
    sent.push(value);
    return new Promise<void>(resolve => {
      settle = resolve;
    });
  };
  return { sent, send, answer: () => settle() };
}

const field = (container: HTMLElement): HTMLInputElement =>
  must(container.querySelector<HTMLInputElement>('input'), 'the field');
const check = (container: HTMLElement): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>('[data-sign-in-check]'), 'Check');
const typeInto = async (input: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const paste = async (input: HTMLInputElement, value: string): Promise<void> => {
  await typeInto(input, value);
  await interact(async () => {
    input.dispatchEvent(new Event('paste', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 5));
  });
};
const enter = async (input: HTMLInputElement): Promise<void> => {
  await interact(() =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
  );
};
const press = async (button: HTMLButtonElement): Promise<void> => {
  await interact(() => button.click());
};
const said = (container: HTMLElement): string =>
  must(container.querySelector('[data-sign-in-code-said]'), 'the sentence').textContent ?? '';

const mountCode = (send: (value: string) => Promise<unknown>, problem?: string) =>
  mount(<SignInCode id="code" label="Code from Claude" kind="code" link={LINK} send={send} problem={problem} />);

describe('SignInCode', () => {
  it('sends a whole pasted code by itself, once, and empties the field at once', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await paste(field(view.container), WHOLE);
    expect(m.sent).toEqual([WHOLE]);
    expect(field(view.container).value).toBe('');
    await view.unmount();
  });

  it('sends ONE request for a paste, Enter and the button together', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    const input = field(view.container);
    await typeInto(input, WHOLE);
    await interact(async () => {
      input.dispatchEvent(new Event('paste', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      check(view.container).click();
      await new Promise(resolve => setTimeout(resolve, 5));
    });
    expect(m.sent).toEqual([WHOLE]);
    await view.unmount();
  });

  it('sends one request for a double press of Check, and for a paste while a check is out', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    const input = field(view.container);
    await typeInto(input, WHOLE);
    await press(check(view.container));
    await press(check(view.container));
    await paste(input, 'zzz999#mine');
    expect(m.sent).toEqual([WHOLE]);
    await interact(() => m.answer());
    await view.unmount();
  });

  it('takes a new paste as a new request once the answer is in', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await paste(field(view.container), WHOLE);
    await interact(() => m.answer());
    await paste(field(view.container), 'zzz999#mine');
    expect(m.sent).toEqual([WHOLE, 'zzz999#mine']);
    await interact(() => m.answer());
    await view.unmount();
  });

  it('does not send a half paste by itself, says so, and leaves it for Check to send once', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await paste(field(view.container), 'abc123');
    expect(m.sent).toEqual([]);
    expect(said(view.container)).toContain('does not look like the whole code');
    expect(said(view.container)).not.toContain('abc123');
    await press(check(view.container));
    expect(m.sent).toEqual(['abc123']);
    await interact(() => m.answer());
    await view.unmount();
  });

  it('never sends the code of an earlier link, by paste or by Check, and empties the field', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await paste(field(view.container), OLD_CODE);
    expect(m.sent).toEqual([]);
    expect(field(view.container).value).toBe('');
    expect(said(view.container)).toContain('earlier link');
    await typeInto(field(view.container), OLD_CODE);
    await press(check(view.container));
    expect(m.sent).toEqual([]);
    await view.unmount();
  });

  it('keeps nothing of the code in the markup, before or after it is sent', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await typeInto(field(view.container), WHOLE);
    expect(view.container.innerHTML).not.toContain('abc123');
    await press(check(view.container));
    expect(view.container.innerHTML).not.toContain('abc123');
    await interact(() => m.answer());
    await view.unmount();
  });

  it('shows the sentence from the machine at the field', async () => {
    const m = machine();
    const view = await mountCode(m.send, 'Claude did not accept that code.');
    expect(said(view.container)).toBe('Claude did not accept that code.');
    await view.unmount();
  });

  it('keeps Check dark until something is typed', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    expect(check(view.container).disabled).toBe(true);
    await typeInto(field(view.container), 'a');
    expect(check(view.container).disabled).toBe(false);
    await view.unmount();
  });

  it('does not treat Enter as an extra request after a paste that already went', async () => {
    const m = machine();
    const view = await mountCode(m.send);
    await paste(field(view.container), WHOLE);
    await enter(field(view.container));
    expect(m.sent).toEqual([WHOLE]);
    await interact(() => m.answer());
    await view.unmount();
  });
});
