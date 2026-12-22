import type { Phone, PhoneKey, PhoneKind } from '../../contract/index.ts';
import type { ScreenRow } from './clean.ts';

/** One sentence back, or the value: the same shape the drivers answer in. */
export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly sentence: string };

/** A phone a backend found running and ready. Its shape is the driver's best knowledge before a picture has been taken. */
export interface Listed extends Phone {
  readonly kind: PhoneKind;
  /** What tells one phone from ANOTHER that came to hold the same id (`adb`'s transport id): a changed value ends the open screen. */
  readonly generation?: string;
  /** A person's own phone (on a cable, or reached over the network), not an emulator or a simulator. */
  readonly real?: boolean;
}

/**
 * WHAT THE WORKER NEEDS FROM A DRIVER, in the channel's own words. One backend per tool (adb, simctl+idb) adapts a driver to
 * this; the worker (`serve.ts`) knows nothing of adb or idb. Every call returns the value or ONE sentence and never throws. Every
 * phone id the worker passes was listed by `list` and opened by this link: the worker checks that before it calls.
 *
 * EVERY CALL TAKES A `signal`: when it fires (the phone was closed, the link ended) the tool call is KILLED. The call settles when the
 * kill is SENT (under 1 ms on Bun 1.4.4) and its child ends a moment later: what protects a close or a redial is the kill, not the count
 * of calls in flight, which waits for the call to settle.
 */
export interface PhoneBackend {
  /** The phones that are running and ready now (a stopped emulator or simulator is not here). */
  list(signal: AbortSignal): Promise<Result<readonly Listed[]>>;
  /** Called when this link opens a phone: reads what a later touch needs (the Apple scale). A refusal is the answer to `open`. */
  open(id: string, signal: AbortSignal): Promise<Result<void>>;
  /** Called when the phone's picture size changes (rotation). */
  resized(id: string, width: number, height: number, signal: AbortSignal): Promise<void>;
  forget(id: string): void;
  /** The screen as a PNG, as the driver took it. */
  screenshot(id: string, signal: AbortSignal): Promise<Result<Uint8Array>>;
  /** Coordinates are the picture's own pixels. */
  tap(id: string, x: number, y: number, signal: AbortSignal): Promise<Result<void>>;
  longPress(id: string, x: number, y: number, ms: number, signal: AbortSignal): Promise<Result<void>>;
  swipe(
    id: string,
    from: readonly [number, number],
    to: readonly [number, number],
    ms: number,
    signal: AbortSignal,
  ): Promise<Result<void>>;
  type(id: string, text: string, signal: AbortSignal): Promise<Result<void>>;
  key(id: string, key: PhoneKey, signal: AbortSignal): Promise<Result<void>>;
  /** The screen's rows in the picture's own pixels (a corner and a size). */
  tree(id: string, signal: AbortSignal): Promise<Result<readonly ScreenRow[]>>;
}
