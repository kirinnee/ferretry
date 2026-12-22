/** What the daemon's main thread and the meter's worker say to each other. Ids, places, instants and a word for how to find the command: no text of a call, ever. */
import type { CallMeterRow } from '../../../contract/call-meter.ts';
import type { Mode } from '../../lib/call-meter/rule.ts';

export type ToMeter =
  /** The ferret's pane process; none: unknown. */
  | { readonly t: 'root'; readonly ferret: string; readonly pid?: number; readonly start?: number }
  | {
      readonly t: 'start';
      readonly ferret: string;
      readonly id: string;
      readonly file: string;
      readonly offset: number;
      readonly at: number;
      readonly mode: Mode;
    }
  /** `startedAt`: when Claude wrote that the command really began (Claude only). */
  | {
      readonly t: 'end';
      readonly ferret: string;
      readonly id: string;
      readonly at: number;
      readonly startedAt?: number;
    }
  | { readonly t: 'tick'; readonly shed: boolean }
  /** The ferret stopped (its open calls are written as not measured); `gone`: it was removed, so its rows go too. */
  | { readonly t: 'ended'; readonly ferret: string; readonly gone: boolean }
  | { readonly t: 'rows'; readonly req: number; readonly ferret: string; readonly file: string };

export type FromMeter =
  | { readonly t: 'rows'; readonly req: number; readonly rows: readonly CallMeterRow[] }
  | { readonly t: 'dropped'; readonly n: number }
  /** A tick is done: the next may be sent. */
  | { readonly t: 'ticked' };
