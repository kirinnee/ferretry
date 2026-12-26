/**
 * THE SIZE OF THE MESSAGE BOX: Compact or Large (Settings › Composer › Size of the box; the owner, 2026-12-26, D16).
 *
 * - Large: the text over the whole width, at least 38 px high, and ALL the keys in their own row under it, also while the box is empty.
 * - Compact: one row (attach, text, send); on a phone, when the text takes two lines the box takes the Large shape and keeps it until it is empty again.
 *
 * ONE SETTING FOR EACH DEVICE, and a device that never chose starts with its own default: a phone Large, a computer Compact. Nothing
 * of the old "Button layout" (stacked, row, auto) is read: its key is gone, and a device that chose then starts like a new one (the
 * owner, 2026-12-26: "no baggage"). Changing the size moves nothing else: the draft, the cursor, the keyboard and the files stay, because
 * only attributes of the same elements change. The item's box wears the same size (it is the same composer).
 */
import { devicePreference, localKey } from '@ferretry/app';
import { type RefObject, useEffect, useState } from 'react';

export const COMPOSER_SIZE_KEY = localKey('conversation', 'composer-size');
export type ComposerSize = 'compact' | 'large';
/** `default` is "never chosen": the device's own start (never written by the setting). */
const preference = devicePreference<ComposerSize | 'default'>(
  COMPOSER_SIZE_KEY,
  ['default', 'compact', 'large'],
  'default',
);

/** What a device that never chose starts with. */
export const startingComposerSize = (phone: boolean): ComposerSize => (phone ? 'large' : 'compact');

export const writeComposerSize = (size: ComposerSize): void => preference.write(size);

/** The size this device draws: its choice, or its start. `phone` is the drawer-width layout the composer is in. */
export function useComposerSize(phone: boolean): ComposerSize {
  const chosen = preference.use();
  return chosen === 'default' ? startingComposerSize(phone) : chosen;
}

/** Above this the field holds two lines (a phone's one line is 36 px, two are 60). */
const TWO_LINES_PX = 48;

/**
 * A COMPACT PHONE BOX THAT HOLDS TWO LINES takes the Large shape (J11) and keeps it until the draft is empty: measured once on the way
 * up and never undone by a line that the wider field makes shorter, so the box cannot flip back and forth under the reader's thumb.
 */
export function useBoxTall(form: RefObject<HTMLElement | null>, active: boolean, empty: boolean): boolean {
  const [tall, setTall] = useState(false);
  useEffect(() => {
    if (empty) setTall(false);
  }, [empty]);
  useEffect(() => {
    const layer = form.current?.querySelector<HTMLElement>('.fy-composer-input-layer');
    if (!active || layer === null || layer === undefined || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => {
      if (layer.getBoundingClientRect().height > TWO_LINES_PX) setTall(true);
    });
    watch.observe(layer);
    return () => watch.disconnect();
  }, [form, active]);
  return active && tall;
}
