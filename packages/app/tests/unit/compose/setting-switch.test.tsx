/**
 * The setting switch: its CHECKED knob is drawn in the accent ink (`bg-accent-fg`; the dark modes keep `bg-fg`, since their accent ink is dark) so it reads as a light knob on the
 * accent track in every theme, and its unchecked knob is not. Style packs override the thumb with their own rules.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { SettingSwitch } from '../../../src/compose/setting-row.tsx';
import { type Mounted, mount, must } from '@ferretry/app/testing';

const thumbOf = (container: HTMLElement): HTMLElement =>
  must(container.querySelector('[data-neo-switch-thumb]'), 'the thumb');

describe('SettingSwitch', () => {
  let mounted: Mounted | undefined;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
  });

  const draw = (checked: boolean) => (
    <>
      <span id="label">Label</span>
      <SettingSwitch checked={checked} labelledBy="label" onChange={() => undefined} />
    </>
  );

  it('should draw the checked thumb in the accent ink', async () => {
    mounted = await mount(draw(true));
    const classes = thumbOf(mounted.container).classList;
    expect(classes.contains('bg-accent-fg')).toBe(true);
    expect(classes.contains('bg-fg')).toBe(false);
    expect(classes.contains('dark:bg-fg')).toBe(true);
  });

  it('should not draw the unchecked thumb in the accent ink', async () => {
    mounted = await mount(draw(false));
    const classes = thumbOf(mounted.container).classList;
    expect(classes.contains('bg-accent-fg')).toBe(false);
    expect(classes.contains('bg-fg')).toBe(true);
  });
});
