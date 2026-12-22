import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { FerretId } from '@ferretry/core-ferrets/contract';

/**
 * Where in the conversation file a launch began: the file's own conversation id (absent for a fresh start, whose file this
 * launch creates) and the byte length that file had before the process started. A record that begins at or after
 * `position` of that file was written by this launch's process; one before it, by an earlier one or by another machine.
 */
export interface LaunchRollout {
  readonly conversation?: string;
  readonly position: number;
}

/** What a harness's launch record says about one launch: its route, its identity, and where in its conversation it began. */
export interface LaunchRecord {
  readonly channel?: 'typed' | 'protocol';
  /** One launch generation: two reads that name the same one saw the same launch. */
  readonly launchId?: string;
  readonly rollout?: LaunchRollout;
}

/**
 * The record a harness wrote when it launched a ferret's CURRENT process, for the pending-call read (a Codex pane call is
 * live only if this launch's process wrote it). Ids and numbers only. `undefined` means unproved (no record, an unreadable
 * one, or a launch whose record could not be committed), never inferred from configuration or from an earlier launch.
 */
export interface LaunchRecordSource {
  recordedLaunch(ferret: FerretId): Promise<LaunchRecord | undefined>;
}

/** The one key `conversation.launch-record` is provided under: the Codex plugin, whose launch record is read. */
export const CODEX_LAUNCH_RECORD_KEY = 'codex';

/**
 * Lets a harness plugin hand Conversation its launch record without Conversation naming that plugin (a `uses` edge would
 * close Conversation → Codex → Runtimes → Usage → Conversation). With no provider the read finds no record, so a pane
 * call is never reported pending.
 */
export const LaunchRecords = defineHook('conversation.launch-record', {
  mode: 'provide',
  key: z.literal(CODEX_LAUNCH_RECORD_KEY),
  value: z.custom<LaunchRecordSource>(),
  takers: ['codex'],
});
