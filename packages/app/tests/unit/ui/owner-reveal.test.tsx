import { afterEach, expect, spyOn, test } from 'bun:test';
import { OwnerReveal } from '../../../src/ui/owner-reveal.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const button = (words: string) =>
  must(
    [...document.querySelectorAll('button')].find(each => each.textContent?.includes(words)),
    words,
  );
const box = () => must(document.querySelector<HTMLTextAreaElement>('[aria-label="Revealed value"]'), 'value box');
const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

async function open(reveal: () => Promise<string>) {
  const mounted = await mount(<OwnerReveal title="Work password" context="Work account (WORK)" reveal={reveal} />);
  await interact(() => button('Reveal').click());
  return mounted;
}

test('the value is fetched only after confirmation and Copy only on a tap; Hide clears the DOM', async () => {
  let reads = 0;
  const copied: string[] = [];
  const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        copied.push(value);
      },
    },
  });
  restores.push(() => {
    if (old === undefined) Reflect.deleteProperty(navigator, 'clipboard');
    else Object.defineProperty(navigator, 'clipboard', old);
  });
  const mounted = await open(async () => {
    reads++;
    return 'synthetic-private-value';
  });
  expect(reads).toBe(0);
  expect(document.body.textContent).toContain('Work account (WORK)');
  await interact(() => button('Confirm').click());
  expect(reads).toBe(1);
  expect(box().value).toBe('synthetic-private-value');
  expect(box().autocomplete).toBe('current-password');
  expect(box().outerHTML).not.toContain('synthetic-private-value');
  expect(copied).toEqual([]);
  await interact(() => button('Copy').click());
  expect(copied).toEqual(['synthetic-private-value']);
  const field = box();
  await interact(() => button('Hide').click());
  expect(field.value).toBe('');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await mounted.unmount();
});

test('the 30-second deadline clears the box and closes the sheet', async () => {
  let now = 0;
  const time = spyOn(Date, 'now').mockImplementation(() => now);
  restores.push(() => time.mockRestore());
  let tick: (() => void) | undefined;
  const interval = spyOn(window, 'setInterval').mockImplementation(((fn: () => void) => {
    tick = fn;
    return 123;
  }) as typeof window.setInterval);
  restores.push(() => interval.mockRestore());
  const mounted = await open(async () => 'synthetic-private-value');
  await interact(() => button('Confirm').click());
  const field = box();
  now = 30_000;
  await interact(() => tick?.());
  expect(field.value).toBe('');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await mounted.unmount();
});

test('leaving the page clears a shown value and a late response cannot repopulate it', async () => {
  let deliver: (value: string) => void = () => {};
  const pending = new Promise<string>(resolve => {
    deliver = resolve;
  });
  const mounted = await open(() => pending);
  await interact(() => button('Confirm').click());
  const field = box();
  await interact(() => window.dispatchEvent(new Event('pagehide')));
  await interact(() => deliver('late-private-value'));
  expect(field.value).toBe('');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await mounted.unmount();
});

test('refusal is a plain sentence and can be retried only on another press', async () => {
  let reads = 0;
  const mounted = await open(async () => {
    reads++;
    throw new Error('must never echo this response');
  });
  await interact(() => button('Confirm').click());
  expect(document.body.textContent).toContain('Nothing was revealed');
  expect(document.body.textContent).not.toContain('must never echo');
  expect(reads).toBe(1);
  await interact(() => button('Confirm').click());
  expect(reads).toBe(2);
  await mounted.unmount();
});

test('leaving the account clears even a detached revealed field node', async () => {
  const mounted = await open(async () => 'synthetic-private-value');
  await interact(() => button('Confirm').click());
  const field = box();
  await mounted.unmount();
  expect(field.value).toBe('');
});

test('clipboard feedback from a hidden reveal cannot mark the next value as copied', async () => {
  let delivered: () => void = () => {};
  const pending = new Promise<void>(resolve => {
    delivered = resolve;
  });
  const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => pending } });
  restores.push(() => {
    if (old === undefined) Reflect.deleteProperty(navigator, 'clipboard');
    else Object.defineProperty(navigator, 'clipboard', old);
  });
  const mounted = await open(async () => 'synthetic-private-value');
  await interact(() => button('Confirm').click());
  await interact(() => button('Copy').click());
  await interact(() => button('Hide').click());
  await interact(() => button('Reveal').click());
  await interact(() => button('Confirm').click());
  await interact(() => delivered());
  expect(button('Copy').textContent).toBe('Copy');
  await mounted.unmount();
});
