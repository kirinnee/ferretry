/** What the daemon's main thread and the meter's worker say to each other. Ids, places, instants and one yes/no: no text of a call, ever. */
import type { CallMeterRow } from '../../../contract/call-meter.ts';

export type ToMeter =
  /** The ferret's pane process (`start` may be an instant, not ticks: the reader compares it); none: unknown. */
  | { readonly t: 'root'; readonly ferret: string; readonly pid?: number; readonly start?: number }
  /** `bg`: the call asked for the background. */
  | {
      readonly t: 'start';
      readonly ferret: string;
      readonly id: string;
      readonly file: string;
      readonly offset: number;
      readonly at: number;
      readonly bg: boolean;
    }
  /** `bg`: the answer says the command goes on (Codex's session): it is followed like a background one. */
  | { readonly t: 'end'; readonly ferret: string; readonly id: string; readonly at: number; readonly bg: boolean }
  | { readonly t: 'tick'; readonly shed: boolean }
  /** The ferret stopped (its open calls are written as not measured); `gone`: it was removed, so its rows go too. */
  | { readonly t: 'ended'; readonly ferret: string; readonly gone: boolean }
  /** Every ferret that exists: rows of any other go (removed while the worker was down). */
  | { readonly t: 'known'; readonly ferrets: readonly string[] }
  | { readonly t: 'rows'; readonly req: number; readonly ferret: string; readonly file: string };

export type FromMeter =
  | { readonly t: 'rows'; readonly req: number; readonly rows: readonly CallMeterRow[] }
  | { readonly t: 'dropped'; readonly n: number }
  /** A tick is done: the next may be sent. */
  | { readonly t: 'ticked' };
