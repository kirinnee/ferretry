/**
 * `GET /v1/usage/system`: how is this computer, and what is slowing the ferrets down? The one answer behind Insights › System.
 *
 * ONLY WHAT THE DAEMON ALREADY KNOWS. Nothing here measures: every figure is the kernel's last machine reading, the limits
 * watcher's last look (every 30 seconds) or the restart queue in memory. A number that was not read is `null`, never 0, and a
 * source that is absent (macOS, ferret limits off) says why in `why` instead of drawing a guess.
 *
 * NUMBERS, FIXED WORDS AND FERRET NAMES ONLY. No command, path or process name leaves, and a FERRET may not read it at all: it
 * names every other ferret. Whether a tile is a problem is the KERNEL's own hold decision (`hold`), never a second limit set here.
 */
import { z } from 'zod';
import { InstantSchema } from './common.ts';

const Bytes = z.number().int().nonnegative();
const Count = z.number().int().nonnegative();

/** The most rows of the last hour one answer carries: 30 seconds apart. */
export const HISTORY_ROWS = 120;

/** The most ferrets one answer lists; the page shows the largest ten and the rest behind "Show all". */
export const SYSTEM_LIMITS = { ferrets: 200, waiting: 100 } as const;

export const SystemHeadlineSchema = z.strictObject({
  /**
   * The worst thing, by weight: a start hold, a pause of optional work, ferrets slowed; or nothing wrong in what could be read
   * (`ok` only when EVERY reading was read and fine, `partly-unknown` when some were not), or the kernel could not tell.
   */
  kind: z.enum(['unknown', 'start-hold', 'optional-paused', 'ferrets-slowed', 'partly-unknown', 'ok']),
  /** `problem` is the only tone that is coloured, and it always comes with the words. */
  tone: z.enum(['ok', 'problem', 'unknown']),
  /** One number and one consequence. */
  text: z.string().min(1).max(240),
  /** At most one short sentence, only when it helps. */
  also: z.string().min(1).max(120).optional(),
});

const Tile = {
  /** The kernel's own decision names this one of the reasons it holds starts or sheds work. */
  problem: z.boolean(),
};

/** One reading of the last hour: load per core, and shares of the whole (0..1); `null` when that reading was not there at that moment. */
const Load = z.number().min(0).finite().nullable();
const Share = z.number().min(0).max(1).nullable();

export const SystemViewSchema = z.strictObject({
  v: z.literal(1),
  at: InstantSchema,
  headline: SystemHeadlineSchema,
  /** `perCpu` is load per core (1 = every core busy); `null`: not read. */
  load: z.strictObject({ perCpu: z.number().nonnegative().finite().nullable(), cpus: Count.nullable(), ...Tile }),
  /** Free is what can still be given out (the kernel's own available-memory opinion); `null`: not known (macOS has none). */
  memory: z.strictObject({ freeBytes: Bytes.nullable(), totalBytes: Bytes.nullable(), ...Tile }),
  /** The disk Ferretry's own state lives on. */
  disk: z.strictObject({ freeBytes: Bytes.nullable(), totalBytes: Bytes.nullable(), ...Tile }),
  daemon: z.strictObject({
    rssBytes: Bytes.nullable(),
    /** The 99th-percentile delay of the daemon's own loop, in ms. */
    p99Ms: z.number().nonnegative().finite().nullable(),
    /** `false` when the kernel calls the loop late; `true` when it does not; `null` when it cannot tell. */
    keepingUp: z.boolean().nullable(),
    ...Tile,
  }),
  /** The kernel's start decision; `null` when it cannot tell (never read as healthy). */
  hold: z
    .strictObject({
      holdStarts: z.boolean(),
      shedOptional: z.boolean(),
      reason: z.enum(['healthy', 'delay', 'memory', 'daemon-memory', 'load', 'disk']),
    })
    .nullable(),
  ferrets: z.discriminatedUnion('known', [
    z.strictObject({
      known: z.literal(true),
      /** When the watcher last looked; absent when it has not (no ferret was running to look at). */
      readAt: InstantSchema.optional(),
      /** The ferrets together went past the fleet's soft memory limit: all of them are slowed, whoever holds the memory. */
      fleetSlowed: z.boolean(),
      /** The running ferrets, largest memory first; one the watcher has no value for comes last with `memoryBytes: null`. */
      rows: z
        .array(
          z.strictObject({
            id: z.string().min(1),
            name: z.string().min(1),
            memoryBytes: Bytes.nullable(),
            /** A number is its cap; `null` is no limit; absent is a cap that could not be read. */
            capBytes: Bytes.nullable().optional(),
            slowed: z.boolean(),
          }),
        )
        .max(SYSTEM_LIMITS.ferrets),
    }),
    z.strictObject({
      known: z.literal(false),
      why: z.enum(['limits-off', 'macos', 'no-cgroups', 'not-yet', 'no-look', 'loading', 'unavailable']),
      /** For `no-look`: when the watcher last looked (too old to show). */
      lastLookAt: InstantSchema.optional(),
    }),
  ]),
  /**
   * The last hour, one row every 30 seconds (at most 120), oldest first. Kept in the daemon's memory only: a restart empties it,
   * so the first row says how far back it really goes.
   */
  history: z
    .array(z.strictObject({ at: InstantSchema, load: Load, memoryFree: Share, diskFree: Share }))
    .max(HISTORY_ROWS),
  waiting: z.strictObject({
    /** Restarts waiting for their ferret's next idle moment; `null`: Ferrets could not say. */
    restarts: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          name: z.string().min(1),
          reason: z.enum(['mid-turn', 'in-flight', 'own-session', 'blocked']),
          since: InstantSchema,
        }),
      )
      .max(SYSTEM_LIMITS.waiting)
      .nullable(),
    /** Ferrets that had a PROCESS stopped for too much memory (the ferret may still run) since this daemon started, the last 20, newest first; `null`: not known. */
    stopped: z
      .array(z.strictObject({ id: z.string().min(1), name: z.string().min(1), at: InstantSchema }))
      .max(SYSTEM_LIMITS.waiting)
      .nullable(),
  }),
});
export type SystemView = z.infer<typeof SystemViewSchema>;

/** `6.4 GB`, `820 MB`: the one spelling of a size, in the daemon's sentences and on the page. */
export function bytesText(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 10) return `${String(Math.round(gb))} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${String(Math.max(1, Math.round(bytes / 1024 ** 2)))} MB`;
}
