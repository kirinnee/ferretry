/**
 * THE WATCH ON THE WIRE (E12): what a person or a ferret sends to start one, what `fy watch show` reads back, and the machine
 * file of its two numbers. The RULES are Part D's (`./watch/`): this file only adds what a stored watch needs beyond them,
 * the checks made when a spec is WRITTEN (a blank target, a bad github name, a URL with a password in it) and the shape of a
 * stored counter. It never restates a rule.
 */
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { defineConfig } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { settingsLoosens } from './loosens.ts';
import { type WatchSpec, WatchSpecSchema } from './watch/spec.ts';

/** `owner/repo` or `owner/repo#12`: GitHub's own name rules (an owner of 1-39 letters, digits or `-`; a repo of 1-100). */
const GITHUB_TARGET = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}(?:#[1-9][0-9]{0,8})?$/u;

/**
 * Text a person is shown and approves must be text they can SEE: no C0 control (a tab apart), DEL, C1, bidi override or
 * zero-width format character, and no line or paragraph separator. One of those lets a command print as another (a carriage
 * return or an escape sequence rewrites the line a terminal shows; a bidi override reorders it).
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export const hasUnseenCharacters = (text: string): boolean => UNSEEN.test(text.replaceAll('\t', ''));

/**
 * A watch spec as it may be STARTED: Part D's schema plus the refusals that only make sense when somebody writes one. The
 * stored form is the same type, so a stored watch is always one that passed these.
 */
export const StartableWatchSpecSchema = WatchSpecSchema.superRefine((watch, ctx) => {
  const { kind, target } = watch.probe;
  const refuse = (message: string): void => {
    ctx.addIssue({ code: 'custom', message, path: ['probe', 'target'] });
  };
  if (target.trim() === '') return refuse('a probe needs a target, and a blank one names nothing');
  if (target.includes('\0')) return refuse('a probe target cannot hold a NUL byte');
  if (hasUnseenCharacters(target))
    return refuse(
      'a probe target cannot hold a control, bidirectional or zero-width character: the owner must see what runs',
    );
  if (hasUnseenCharacters(watch.wake))
    ctx.addIssue({
      code: 'custom',
      message: 'the ferret to wake cannot hold a control, bidirectional or zero-width character',
      path: ['wake'],
    });
  if (kind === 'github' && !GITHUB_TARGET.test(target))
    return refuse('a github target is owner/repo or owner/repo#number');
  if (kind === 'file' && (target.startsWith('/') || target.split('/').includes('..')))
    return refuse("a file probe names a path inside the lead's folder, relative to it, with no `..`");
  if (kind === 'http') {
    // `new URL` THROWS on a non-URL, and zod runs this after Part D's own checks failed: a typo is a 400, never a 500.
    if (!URL.canParse(target)) return refuse('an http target is a full URL, such as https://example.com/health');
    const url = new URL(target);
    if (url.username !== '' || url.password !== '')
      return refuse('a URL with a name or password in it is refused: a watch never carries a secret');
  }
});

export const WatchStartRequestSchema = z.strictObject({ spec: StartableWatchSpecSchema });
export type WatchStartRequest = z.infer<typeof WatchStartRequestSchema>;

/** The digest the owner read in `fy watch show`: approving is approving exactly that spec. */
export const WatchApproveRequestSchema = z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/u) });
export type WatchApproveRequest = z.infer<typeof WatchApproveRequestSchema>;

/** What a stop may name: the digest of the start the owner was shown, so a card that is out of date stops nothing. */
export const WatchStopRequestSchema = z.strictObject({
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
});

export const WATCH_STATES = ['active', 'stopped', 'ended'] as const;
export type WatchState = (typeof WATCH_STATES)[number];

const OptionalInstant = InstantSchema.optional();

/** The quiet counter as it is stored (Part D's `WatchStats`, parsed on the way out of the database). */
export const WatchStatsSchema = z.strictObject({
  checks: z.number().int().min(0),
  wakes: z.number().int().min(0),
  quietRun: z.number().int().min(0),
  quietSince: OptionalInstant,
  lastRunAt: OptionalInstant,
  lastTickAt: OptionalInstant,
  startedAt: InstantSchema,
  stoppedAt: OptionalInstant,
  failuresInARow: z.number().int().min(0),
  lastFingerprint: z.string().min(1).max(256).optional(),
});

export const WatchCheckRowSchema = z.strictObject({
  tickAt: InstantSchema,
  at: InstantSchema,
  outcome: z.enum(['quiet', 'wake']),
  /** A fixed code and Part D's detail, never probe text. */
  reason: z.string().max(300),
});
export type WatchCheckRow = z.infer<typeof WatchCheckRowSchema>;

export const WatchRowSchema = z.strictObject({
  task: CardIdSchema,
  state: z.enum(WATCH_STATES),
  /** `approved` is the only state a probe runs in. */
  approval: z.enum(['approved', 'pending']),
  /** The sha-256 binding the spec, the lead, the lead's folder and this start of the watch: what `approve` must name. */
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  /** The folder the lead's probes run in, which the approval is bound to; absent when it cannot be read. */
  folder: z.string().optional(),
  lead: z.string().min(1),
  creator: z.string().min(1),
  spec: WatchSpecSchema,
  stats: WatchStatsSchema,
  brokenReported: z.boolean(),
  window: z.strictObject({
    state: z.enum(['running', 'passed-quiet', 'passed-with-wakes', 'stopped']),
    canProve: z.boolean(),
  }),
  /** One plain sentence for the lead on how to get what it wanted at once (a command that names `gh` asks the owner; a github probe does not). Absent when there is none. */
  note: z.string().max(400).optional(),
  /** True when the lead started this watch itself and nobody said yes (`approvedBy` is `self`): the item for the owner is one quiet line, not a question. */
  startedAlone: z.boolean().optional(),
  /** The messages it sent its lead in the last 24 hours; at {@link MAX_WATCH_MESSAGES} it is silent until the oldest is a day old. Absent: a daemon without that limit. */
  messagesToday: z.number().int().min(0).optional(),
  /** The newest checks first: the Log, bounded. */
  recent: z.array(WatchCheckRowSchema).max(20),
});
export type WatchRow = z.infer<typeof WatchRowSchema>;

/**
 * The most messages one watch sends its lead in 24 hours, so that a yes on the agenda opens no cost without an end (owner decision, 23 Dec 2026). What the
 * checks find beyond them is kept in the Log. Only a new start, which needs the owner's yes, begins at none again.
 */
export const MAX_WATCH_MESSAGES = 10;
/** The most checks a watch's Log keeps; older ones are dropped in the write of a newer one, but never one that sent a message in the last 24 hours. */
export const MAX_WATCH_LOG = 500;
/** Watches (active or waiting for approval) one machine holds. */
export const MAX_WATCHES = 200;
/**
 * A WATCH A FERRET STARTS FOR ITSELF BEGINS AT ONCE (owner, 28 Dec 2026, point 176), and only under these rules: the starter is the ferret it wakes,
 * its own mode runs any command unasked or the check is only a look at a file or a public page, the watch ends within {@link SELF_START_DAYS} days, and the ferret holds fewer than
 * {@link SELF_START_LIMIT} such watches. Anything else asks the owner once, as before.
 */
export const SELF_START_DAYS = 30;
export const SELF_START_LIMIT = 5;
/** The mark a watch row carries when a start without a yes is closed to it: its self-given yes was taken back, or a person stopped it or turned its question away. Only a person's yes lifts it. */
export const BARRED = 'barred';

/**
 * `config/watch.yaml`: the two numbers of the probe runner. Both are tightened by going DOWN (more wakes about a broken
 * probe, fewer probes at once); a raise waits for the owner, like every loop limit.
 */
export const WatchSettingsSchema = z.strictObject({
  /** Probe failures in a row before the watch says its probe is broken (Part D's `brokenAfter`): a whole number from 1. */
  brokenAfter: z.number().int().min(1).max(100).default(3),
  /** Probes running at once on the machine. */
  maxProbes: z.number().int().min(1).max(8).default(4),
});
export type WatchSettings = z.infer<typeof WatchSettingsSchema>;
export const DEFAULT_WATCH_SETTINGS: WatchSettings = WatchSettingsSchema.parse({});

export const WATCH_CONFIG = defineConfig({
  file: 'watch.yaml',
  schema: WatchSettingsSchema,
  axis: 'configure',
  loosens: (before: WatchSettings | undefined, after: WatchSettings | undefined) =>
    settingsLoosens({ lower: ['brokenAfter', 'maxProbes'] }, DEFAULT_WATCH_SETTINGS)(before, after),
  names: {
    brokenAfter: 'Failed looks in a row before a watch counts as broken',
    maxProbes: 'Most watches that look at the same time',
  },
});

export type { WatchSpec };

/**
 * The slot of the Agenda's topic page that Loops fills (the Watches tab), written out as the Agenda names it
 * (`agenda/contract/slots.ts`: Loops imports nothing of Agenda's, and a test in Agenda pairs the two names).
 */
export const TOPIC_WATCHES_SLOT = 'agenda.topic-watches' as const;
/** The Log tab's checks: the recent checks of the topic's watches, newest first. */
export const TOPIC_CHECKS_SLOT = 'agenda.topic-checks' as const;
