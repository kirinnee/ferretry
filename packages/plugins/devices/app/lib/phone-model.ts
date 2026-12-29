import { type PhoneKey, type PhoneKind, keyAbility } from '@ferretry/plugin-remotes/contract';
import type { PhoneView, ViewerInput } from '../../contract/index.ts';

/** The shell's name for the panel of the phones; its tabs are `<panel>:<phone>`. */
export const PHONES_PANEL = 'devices.phones';

/** A phone's own tab in that panel. */
export const phoneTab = (phone: Pick<PhoneView, 'worker' | 'id'>): string => `${phone.worker}/${phone.id}`;

/**
 * One button of the tab's top row. `key` is what the phone is sent; the order is the row's order. A button the phone's driver
 * cannot press is still drawn, greyed, with `reason`: what each kind can press is named once, in the remotes contract
 * (`PHONE_ABILITIES`), so this row can never offer something no driver can do without saying so.
 */
export interface PhoneControl {
  readonly key: PhoneKey;
  readonly label: string;
  /** Set exactly when the button cannot be pressed on this kind of phone: a sentence a person can read. */
  readonly reason?: string;
}

/** The buttons each kind of phone is drawn with, in order (design: Android Back, Home, Recents, Rotate; Apple Home, Side, Rotate, Shake; Watch Crown, Side). */
const ROWS: Readonly<Record<PhoneKind, readonly { readonly key: PhoneKey; readonly label: string }[]>> = {
  android: [
    { key: 'back', label: 'Back' },
    { key: 'home', label: 'Home' },
    { key: 'recents', label: 'Recents' },
    { key: 'rotate', label: 'Rotate' },
  ],
  ios: [
    { key: 'home', label: 'Home' },
    { key: 'side', label: 'Side button' },
    { key: 'rotate', label: 'Rotate' },
    { key: 'shake', label: 'Shake' },
  ],
  ipados: [
    { key: 'home', label: 'Home' },
    { key: 'side', label: 'Top button' },
    { key: 'rotate', label: 'Rotate' },
    { key: 'shake', label: 'Shake' },
  ],
  watchos: [
    { key: 'crown', label: 'Crown' },
    { key: 'side', label: 'Side button' },
  ],
};
export const controlsFor = (kind: PhoneKind): readonly PhoneControl[] =>
  ROWS[kind].map(button => {
    const ability = keyAbility(kind, button.key);
    return ability.can ? button : { ...button, reason: ability.reason };
  });

/** What the phone is, in a person's words. */
export const KIND_WORDS: Readonly<Record<PhoneKind, string>> = {
  android: 'Android',
  ios: 'iPhone',
  ipados: 'iPad',
  watchos: 'Apple Watch',
};

/**
 * The part of `box` the picture really covers. The picture is drawn `object-fit: contain` in a frame that may be a different
 * shape (a landscape picture in a narrow, tall frame leaves bars above and below), so only this rectangle is the phone.
 */
export function fittedRect(
  box: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  screen: { readonly width: number; readonly height: number },
): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } {
  if (screen.width <= 0 || screen.height <= 0) return { left: box.left, top: box.top, width: 0, height: 0 };
  const scale = Math.min(box.width / screen.width, box.height / screen.height);
  const width = screen.width * scale;
  const height = screen.height * scale;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

/**
 * Where a pointer is on the drawn picture, as a point on the phone's own screen; `undefined` outside the picture itself (the
 * letterbox bars of a frame that is a different shape are not the phone).
 */
export function phonePoint(
  pointer: { readonly clientX: number; readonly clientY: number },
  frame: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  screen: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } | undefined {
  const box = fittedRect(frame, screen);
  if (box.width <= 0 || box.height <= 0) return undefined;
  const fx = (pointer.clientX - box.left) / box.width;
  const fy = (pointer.clientY - box.top) / box.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return undefined;
  return {
    x: Math.min(screen.width - 1, Math.round(fx * screen.width)),
    y: Math.min(screen.height - 1, Math.round(fy * screen.height)),
  };
}

/** A touch message for the stream. The coordinates are clamped to what the contract accepts. */
export const touchInput = (
  action: 'down' | 'move' | 'up',
  pointer: number,
  point: { readonly x: number; readonly y: number },
): ViewerInput => ({
  t: 'touch',
  action,
  pointer: Math.max(0, Math.min(9, Math.trunc(pointer))),
  x: Math.max(0, Math.min(8192, point.x)),
  y: Math.max(0, Math.min(8192, point.y)),
});

/** A typed character or a Backspace/Enter as the message the phone takes; any other key is not sent. */
export function keyInput(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}): ViewerInput | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  if (event.key === 'Enter') return { t: 'key', key: 'enter' };
  if (event.key === 'Backspace') return { t: 'key', key: 'backspace' };
  return [...event.key].length === 1 ? { t: 'text', text: event.key } : undefined;
}

/**
 * The sentence for a refusal. A phone holds whatever is signed in on it, so the grant and the unlock are what stand between
 * a screen and its viewer, and a person who has neither is told so plainly instead of seeing a blank tab.
 */
export function refusalSentence(cause: unknown): string {
  const status = typeof cause === 'object' && cause !== null && 'status' in cause ? Number(cause.status) : 0;
  if (status === 401 || status === 403) {
    return 'This device is not allowed to see phone screens. Unlock this machine with your passkey, or ask the owner to give this device the "device" grant.';
  }
  return cause instanceof Error && cause.message !== '' ? cause.message : 'The phone did not answer.';
}
