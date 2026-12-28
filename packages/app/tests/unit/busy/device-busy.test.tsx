/** THE DEVICE IS BUSY while a call or a dictation holds it, by count: two holds end one by one. */
import { afterEach, describe, expect, it } from 'bun:test';
import { deviceIsBusy, holdDeviceBusy, useDeviceBusy } from '../../../src/busy/device-busy.ts';
import { ensureDom, forgetDeviceBusy, interact, type Mounted, mount } from '../../../src/testing/index.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const Word = () => <p data-word="">{useDeviceBusy() ? 'busy' : 'free'}</p>;
const word = (): string | null | undefined => view?.container.querySelector('[data-word]')?.textContent;

describe('the device busy count', () => {
  it('is free at first, busy while anything holds it, and free when the last hold lets go', () => {
    expect(deviceIsBusy()).toBe(false);
    const call = holdDeviceBusy('call');
    const dictation = holdDeviceBusy('dictation');
    expect(deviceIsBusy()).toBe(true);
    call();
    expect(deviceIsBusy()).toBe(true);
    dictation();
    expect(deviceIsBusy()).toBe(false);
  });

  it('lets go once: a second release of the same hold does not free another one', () => {
    const first = holdDeviceBusy('call');
    const second = holdDeviceBusy('dictation');
    first();
    first();
    expect(deviceIsBusy()).toBe(true);
    second();
    expect(deviceIsBusy()).toBe(false);
  });

  it('starts clean for a suite, and the release of a forgotten hold frees nothing else', () => {
    const left = holdDeviceBusy('call');
    forgetDeviceBusy();
    expect(deviceIsBusy()).toBe(false);
    const own = holdDeviceBusy('dictation');
    left();
    expect(deviceIsBusy()).toBe(true);
    own();
    expect(deviceIsBusy()).toBe(false);
  });

  it('redraws what reads it when it changes', async () => {
    view = await mount(<Word />);
    expect(word()).toBe('free');
    let release = (): void => undefined;
    await interact(() => {
      release = holdDeviceBusy('call');
    });
    expect(word()).toBe('busy');
    await interact(() => release());
    expect(word()).toBe('free');
  });
});
