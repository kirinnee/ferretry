/**
 * THE LOOPS HALF OF THIS PLUGIN, handed to the plugin that switches it on. The rows of rounds and of watches stand in one file
 * (`loops.sqlite`), so one plugin owns them; but watches are on by themselves and loops only by the owner's own line (`rounds: on`).
 * So this plugin runs the watches, and the `rounds` plugin asks for the rest here. Nobody asks: no loop file is read, no run is stepped.
 */
import { definePort } from '@ferretry/kernel/contract';
import type { ServedEndpoints } from '@ferretry/kernel/manifest';
import type { LoopNowSource, RoundRolesSource, TaskCourse, WorkDispatchTaker } from '@ferretry/plugin-board/contract';
import type { LoopsEndpoints } from './endpoints.ts';
import type { LoopsApi } from './port.ts';

export interface RoundsHalf {
  /** Every `/v1/loops`, `/v1/rounds`, `/v1/loop-settings` and `/v1/loop-halt` route. */
  readonly routes: ServedEndpoints<typeof LoopsEndpoints>;
  readonly api: LoopsApi;
  readonly course: TaskCourse;
  readonly roles: RoundRolesSource;
  readonly dispatch: WorkDispatchTaker;
  readonly loopNow: LoopNowSource;
  beforeListen(): Promise<void>;
}

export interface RoundsHalfApi {
  /** Builds the half once; asked again it answers the same one. */
  start(): RoundsHalf;
}
export const RoundsHalfPort = definePort<RoundsHalfApi>('loops.rounds-half');
