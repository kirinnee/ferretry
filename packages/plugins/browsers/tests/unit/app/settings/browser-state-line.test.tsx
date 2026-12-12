/**
 * The Status line's Refresh button says it is working while the machine is asked, and is free again after (B5-24).
 */
import { afterEach, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { BrowserStateLine } from '../../../../app/features/settings/browser-state-line.tsx';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

it('Refresh spins while the state is being read, and is a plain button again once the machine answered', async () => {
  const releases: (() => void)[] = [];
  const client = {
    call: () =>
      new Promise(resolve => {
        releases.push(() => resolve({ state: 'stopped' }));
      }),
  } as never;
  view = await mount(<BrowserStateLine client={client} savedProxy={false} />);
  const refresh = () =>
    must(view?.container.querySelector<HTMLButtonElement>('[data-browser-state-refresh]'), 'the Refresh button');
  expect(refresh().getAttribute('aria-busy')).toBe('true');
  expect(refresh().getAttribute('aria-disabled')).toBe('true');
  expect(refresh().querySelector('.kt-btn__lead')).not.toBeNull();
  expect(releases).toHaveLength(1);
  await interact(async () => releases[0]?.());
  await settle();
  expect(refresh().getAttribute('aria-busy')).toBeNull();
  expect(refresh().disabled).toBe(false);
  expect(refresh().textContent).toBe('Refresh');
  await interact(() => refresh().click());
  expect(refresh().getAttribute('aria-busy')).toBe('true');
  expect(releases).toHaveLength(2);
});
