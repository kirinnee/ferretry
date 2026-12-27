import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { PasswordAsk } from '../../../app/features/host-tools/password-ask.tsx';
import { type PasswordField, usePasswordField } from '../../../app/features/host-tools/password-field.ts';

ensureDom();

/** One page with the shared field: the five ways of emptying it, once, for every page that draws it (Custom, Express, Settings). */
let field: PasswordField | undefined;
let view: Mounted | undefined;
let clock: ManualClock | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  clock?.restore();
  clock = null;
  await view?.unmount();
  view = undefined;
  field = undefined;
});

function Page({ open }: { readonly open: boolean }): ReactNode {
  const f = usePasswordField({ open });
  field = f;
  return <PasswordAsk secret={f.ref} user="anna" onInput={f.onInput} onEnter={() => undefined} runs={undefined} />;
}
const input = (): HTMLInputElement => {
  const el = view?.container.querySelector<HTMLInputElement>('input[type="password"]');
  if (el === null || el === undefined) throw new Error('no field');
  return el;
};
const typeInto = async (value: string): Promise<void> => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('the shared password field: five ways to empty it', () => {
  it('1. the press: take() reads the value ONCE and the field is empty at once', async () => {
    view = await mount(<Page open />);
    await typeInto(' MARKER 1 ');
    expect(field?.filled).toBe(true);
    let given: string | undefined;
    await interact(() => {
      given = field?.take();
    });
    expect(given).toBe(' MARKER 1 ');
    expect(input().value).toBe('');
    expect(field?.filled).toBe(false);
    await interact(() => {
      given = field?.take();
    });
    expect(given).toBeUndefined();
  });

  it('2. Back: close() empties it and the two minutes are not counted', async () => {
    view = await mount(<Page open />);
    await typeInto('MARKER 2');
    await interact(() => field?.close());
    expect(input().value).toBe('');
    await interact(() => {
      clock?.advance(125_000);
    });
    expect(field?.timedOut).toBe(false);
  });

  it('3. two minutes without an answer: emptied, timedOut, and again() brings the field back', async () => {
    view = await mount(<Page open />);
    await typeInto('MARKER 3');
    await interact(() => {
      clock?.advance(125_000);
    });
    expect(input().value).toBe('');
    expect(field?.timedOut).toBe(true);
    await interact(() => field?.again());
    expect(field?.timedOut).toBe(false);
  });

  it('3a. after the time-out and Try again the two minutes run anew: two more minutes without a key close the field again', async () => {
    view = await mount(<Page open />);
    await typeInto('MARKER 3a');
    await interact(() => {
      clock?.advance(125_000);
    });
    expect(field?.timedOut).toBe(true);
    await interact(() => field?.again());
    expect(field?.timedOut).toBe(false);
    await interact(() => {
      clock?.advance(125_000);
    });
    expect(field?.timedOut).toBe(true);
  });

  it('3b. every key starts the two minutes anew, and a closed field counts nothing', async () => {
    view = await mount(<Page open />);
    await typeInto('a');
    await interact(() => {
      clock?.advance(100_000);
    });
    await typeInto('ab');
    await interact(() => {
      clock?.advance(100_000);
    });
    expect(field?.timedOut).toBe(false);
    await view.render(<Page open={false} />);
    await interact(() => {
      clock?.advance(300_000);
    });
    expect(field?.timedOut).toBe(false);
  });

  it('4. the page goes to the background: emptied', async () => {
    view = await mount(<Page open />);
    await typeInto('MARKER 4');
    await interact(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(input().value).toBe('');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('5. the step is left: the field is emptied when the page goes away', async () => {
    view = await mount(<Page open />);
    await typeInto('MARKER 5');
    const el = input();
    await view.unmount();
    view = undefined;
    expect(el.value).toBe('');
  });
});
