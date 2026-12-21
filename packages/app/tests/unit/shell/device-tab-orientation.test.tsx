import { afterEach, describe, expect, test } from 'bun:test';
import { TabOrientationSetting } from '../../../src/shell/device-tab-orientation.tsx';
import { readTabOrientation, TAB_ORIENTATION_KEY, writeTabOrientation } from '../../../src/ui/tab-orientation.ts';
import { interact, mount, must } from '../../support/dom.ts';

afterEach(() => {
  writeTabOrientation('horizontal');
  globalThis.localStorage?.removeItem(TAB_ORIENTATION_KEY);
});

describe('Settings › This device › Tab bar', () => {
  test('is a row along the top until this device chooses the side rail, and the choice is kept in this browser', async () => {
    expect(readTabOrientation()).toBe('horizontal');
    const view = await mount(<TabOrientationSetting />);
    try {
      const radio = (name: string): HTMLInputElement =>
        must(
          [...view.container.querySelectorAll<HTMLLabelElement>('label')]
            .find(label => label.textContent === name)
            ?.querySelector('input') ?? null,
          name,
        );
      expect(radio('Top').checked).toBe(true);
      await interact(() => radio('Side rail').click());
      expect(readTabOrientation()).toBe('vertical');
      expect(globalThis.localStorage?.getItem(TAB_ORIENTATION_KEY)).toBe('vertical');
      expect(radio('Side rail').checked).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});
