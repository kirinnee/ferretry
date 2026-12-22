/**
 * The setting preview: it RESTS on the selected value (never blank, never a loop), plays ONE movement when the value
 * changes and goes back to rest when its own timer (not an `animationend`) runs out, shows the final frame under reduced motion, pauses a movement in a
 * hidden tab, draws a skeleton for a lazy scene, and has a slot in the row.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { lazy } from 'react';
import { SETTING_PREVIEW_PLAY_MS, SettingPreview } from '../../../src/compose/setting-preview.tsx';
import { SettingRow } from '../../../src/compose/setting-row.tsx';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
} from '@ferretry/app/testing';

const scene = (name: string) => <span data-scene={name}>{name}</span>;

const frameOf = (container: HTMLElement): HTMLElement =>
  must(container.querySelector('[data-setting-preview]'), 'the frame');
const stateOf = (container: HTMLElement): string | null => frameOf(container).getAttribute('data-sp-state');
const scenesIn = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-scene]')].map(node => node.getAttribute('data-scene') ?? '');
let clock: ManualClock;
beforeEach(() => {
  ensureDom(); // registering the DOM swaps the page's timers: it comes first, then the clock
  clock = installManualClock();
});
afterEach(() => clock.restore());
/** Let the movement's own timer run out: the page clock moves, nothing really waits. */
const waitForRest = async (): Promise<void> => {
  await interact(async () => undefined); // the effect that arms the timer has run before the clock moves
  await interact(async () => {
    clock.advance(SETTING_PREVIEW_PLAY_MS + 150);
  });
};

const setVisibility = async (state: 'visible' | 'hidden'): Promise<void> => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  await interact(() => document.dispatchEvent(new Event('visibilitychange')));
};

describe('SettingPreview', () => {
  let mounted: Mounted | undefined;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
    delete document.documentElement.dataset.motion;
    Reflect.deleteProperty(document, 'visibilityState');
  });

  const preview = (value = 'right', before: string | null = 'left') => (
    <SettingPreview
      label="The menu on the right"
      value={value}
      {...(before === null ? {} : { before: scene(before) })}
      after={scene(value)}
    />
  );

  it('should play before then after ONCE when the value changes, then rest when its timer runs out', async () => {
    mounted = await mount(preview('right'));
    expect(stateOf(mounted.container)).toBe('still');
    expect(scenesIn(mounted.container)).toEqual(['right']);
    await mounted.render(preview('left-rail'));
    expect(stateOf(mounted.container)).toBe('playing');
    expect(scenesIn(mounted.container)).toEqual(['left', 'left-rail']);
    expect(stateOf(mounted.container)).toBe('playing');
    await waitForRest();
    expect(stateOf(mounted.container)).toBe('still');
    // It rests on the selected value and does not start again by itself: it does not loop.
    expect(scenesIn(mounted.container)).toEqual(['left-rail']);
    await waitForRest();
    expect(stateOf(mounted.container)).toBe('still');
  });

  it('should hold its timer while paused and restart it for a new value', async () => {
    mounted = await mount(preview('right'));
    await mounted.render(preview('left-rail'));
    await setVisibility('hidden');
    // A hidden tab holds the movement however long it stays hidden.
    await interact(async () => {
      clock.advance(SETTING_PREVIEW_PLAY_MS + 150);
    });
    expect(stateOf(mounted.container)).toBe('paused');
    expect(scenesIn(mounted.container)).toEqual(['left', 'left-rail']);
    await setVisibility('visible');
    expect(stateOf(mounted.container)).toBe('playing');
    await waitForRest();
    expect(stateOf(mounted.container)).toBe('still');
  });

  it('should play again when the value goes back to the one it just left', async () => {
    mounted = await mount(preview('right'));
    await mounted.render(preview('left-rail'));
    await mounted.render(preview('right'));
    expect(stateOf(mounted.container)).toBe('playing');
  });

  it('should start the new stage from the start (a new stage per value)', async () => {
    mounted = await mount(preview('right'));
    const first = must(mounted.container.querySelector('.fy-sp__stage'), 'the stage');
    await mounted.render(preview('left-rail'));
    const second = must(mounted.container.querySelector('.fy-sp__stage'), 'the stage');
    expect(second).not.toBe(first);
    expect(frameOf(mounted.container).getAttribute('data-sp-value')).toBe('left-rail');
  });

  it('should show only the final state when Settings asks for reduced motion', async () => {
    document.documentElement.dataset.motion = 'reduced';
    mounted = await mount(preview('right'));
    await mounted.render(preview('left-rail'));
    expect(stateOf(mounted.container)).toBe('still');
    expect(scenesIn(mounted.container)).toEqual(['left-rail']);
  });

  it('should drop to the final state when motion is turned off while it plays', async () => {
    mounted = await mount(preview('right'));
    await mounted.render(preview('left-rail'));
    expect(scenesIn(mounted.container)).toEqual(['left', 'left-rail']);
    await interact(() => {
      document.documentElement.dataset.motion = 'reduced';
    });
    await interact(() => undefined);
    expect(stateOf(mounted.container)).toBe('still');
    expect(scenesIn(mounted.container)).toEqual(['left-rail']);
  });

  it('should show only the final state when there is no before', async () => {
    mounted = await mount(preview('right', null));
    await mounted.render(preview('left-rail', null));
    expect(stateOf(mounted.container)).toBe('still');
    expect(scenesIn(mounted.container)).toEqual(['left-rail']);
  });

  it('should draw a same-size skeleton, never an empty box, while a lazy scene has not mounted', async () => {
    const Never = lazy(() => new Promise<{ default: () => null }>(() => undefined));
    mounted = await mount(<SettingPreview label="Lazy" value="a" before={scene('b')} after={<Never />} />);
    const frame = frameOf(mounted.container);
    expect(frame.querySelector('[data-sp-skeleton]')).not.toBeNull();
  });
});

describe('SettingRow preview slot', () => {
  let mounted: Mounted | undefined;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
  });

  it('should draw the preview between the name and the control, and nothing when there is none', async () => {
    mounted = await mount(
      <ul>
        <SettingRow name="Side" preview={rowPreview()} control={() => <button type="button">Right</button>} />
        <SettingRow name="Density" control={() => <button type="button">Compact</button>} />
      </ul>,
    );
    const rows = [...mounted.container.querySelectorAll('[data-setting-row]')];
    const [side, density] = rows;
    const slot = must(side?.querySelector('[data-setting-preview-slot]'), 'the slot');
    expect(slot.querySelector('[data-setting-preview]')).not.toBeNull();
    expect(slot.nextElementSibling?.hasAttribute('data-setting-controls')).toBe(true);
    expect(density?.querySelector('[data-setting-preview-slot]')).toBeNull();
  });
});

function rowPreview() {
  return <SettingPreview label="Right" value="right" before={scene('left')} after={scene('right')} />;
}
