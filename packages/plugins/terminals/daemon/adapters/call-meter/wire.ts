/** What the daemon's main thread and the meter's worker say to each other. Ids, places and instants only: no text of a call, ever. */
import type { CallMeterRow } from '../../../contract/call-meter.ts';

export type ToMeter =
  | { readonly t: 'root'; readonly ferret: string; readonly pid?: number; readonly start?: number }
  | {
      readonly t: 'start';
      readonly ferret: string;
      readonly id: string;
      readonly file: string;
      readonly offset: number;
      readonly at: number;
      readonly now: number;
    }
  | { readonly t: 'end'; readonly ferret: string; readonly id: string; readonly at: number; readonly now: number }
  | { readonly t: 'tick'; readonly now: number; readonly shed: boolean }
  /** The ferret ended: what it had open is written as not measured. */
  | { readonly t: 'ended'; readonly ferret: string }
  /** The ferret was removed: its rows go too. */
  | { readonly t: 'gone'; readonly ferret: string }
  | { readonly t: 'rows'; readonly req: number; readonly ferret: string; readonly file: string };

export type FromMeter =
  | { readonly t: 'rows'; readonly req: number; readonly rows: readonly CallMeterRow[] }
  | { readonly t: 'dropped'; readonly n: number };
