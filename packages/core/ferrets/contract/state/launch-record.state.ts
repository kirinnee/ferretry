import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { widenLaunchRecord } from './launch-record.upgrade.ts';

/**
 * WHAT A LAUNCH LOADED, written once when the pane has started: `state/ferrets/<ferret>/launch-record.json`.
 *
 * Names and sizes only. An entry never carries a file's contents, an instruction's words, an MCP server's configuration or
 * any value a launch resolved from the Vault: just what the part is called, where it came from and how many bytes it is.
 * The Context view reads it to say what every turn of that ferret pays for. A ferret launched without one has NO record: no
 * reader may stand in the current settings for what it was launched with (5.0 keeps no fallback for older data).
 */
export const LAUNCH_RECORD_KINDS = ['instruction', 'mcp', 'skill', 'instruction-file', 'brief'] as const;
export const LaunchRecordKindSchema = z.enum(LAUNCH_RECORD_KINDS);
export type LaunchRecordKind = z.infer<typeof LaunchRecordKindSchema>;

/** The most entries one record keeps and the longest name or source one entry carries. */
export const LAUNCH_RECORD_MAX_ENTRIES = 200;
export const LAUNCH_RECORD_NAME_MAX = 120;
export const LAUNCH_RECORD_SOURCE_MAX = 240;

export const LaunchRecordEntrySchema = z.strictObject({
  kind: LaunchRecordKindSchema,
  /** What the part is called: an MCP server's or a skill's name, an instruction section's id, a file's name. */
  name: z.string().min(1).max(LAUNCH_RECORD_NAME_MAX),
  /** Where it came from (a file's path inside the work folder, a skill's folder); absent for a part with no path. */
  source: z.string().min(1).max(LAUNCH_RECORD_SOURCE_MAX).optional(),
  /** The part's size in bytes; `null` when the launch could not state it (never a made-up 0). */
  bytes: z.number().int().nonnegative().nullable(),
  /** A fingerprint of one of FERRETRY'S OWN rules, never of a person's words: enough to tell that they were changed. Absent on a launch from before it was kept. */
  digest: z.string().min(1).max(20).optional(),
});
export type LaunchRecordEntry = z.infer<typeof LaunchRecordEntrySchema>;

export const LaunchRecordSchema = z.strictObject({
  at: InstantSchema,
  entries: z.array(LaunchRecordEntrySchema).max(LAUNCH_RECORD_MAX_ENTRIES),
  /**
   * The line that tells a running ferret some of Ferretry's rules are others now: for which words it was left, and whether the ferret has `read` them
   * (`fy instructions --text changed`). The next change then starts from these. A launch writes the record anew, without it.
   */
  told: z
    .strictObject({
      note: z.string().max(20),
      sections: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(LAUNCH_RECORD_NAME_MAX),
            bytes: z.number().int().nonnegative(),
            digest: z.string().min(1).max(20),
          }),
        )
        .max(LAUNCH_RECORD_MAX_ENTRIES),
      read: z.boolean(),
    })
    .optional(),
});
export type LaunchRecord = z.infer<typeof LaunchRecordSchema>;

export const FerretLaunchRecordFiles = defineState({
  name: 'launch-record',
  path: '*/launch-record.json',
  store: 'json',
  format: 2,
  upgrade: { from: 1, run: widenLaunchRecord },
  schema: LaunchRecordSchema,
  maxBytes: 128 * 1024, // 200 entries of at most ~450 bytes
  mode: 0o600,
  onDamaged: {
    narrower: 'a damaged launch-record.json reads as no launch record, so the Context view says there is none',
  },
});
