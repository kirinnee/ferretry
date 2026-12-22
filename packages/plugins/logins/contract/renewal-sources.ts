import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * THE RENEWAL SOURCES LOGINS LOOKS UP ON EVERY PASS (W1-20 part B, W1-21). Two slots: the installed tools (Tools fills) and the reminder sender (Agenda fills).
 *
 * The refresher's second group walks the installed tools. Tools owns them, and Tools needs Logins (a tool's own sign-in is a
 * login), so Logins cannot hold a port to Tools: that would close the loop tools → projects → runtimes → logins. The direction is
 * turned round with the hook mechanism Logins already uses for `logins.used-by`: Logins DECLARES the slot here and looks the
 * contribution up on each pass; Tools fills it. With nothing in the slot (a build without Tools) there is no tool to renew,
 * exactly as before.
 *
 * WHAT CROSSES IS PLAIN DATA ONLY: names, ids, instants and closed outcomes. Never a token, never a command's output, never a
 * secret. The contributor runs the time-left command through its OWN shared runner, reads the output itself and hands back only
 * the seconds; revision, expiry and deadline checks stay inside the contributor. Everything it hands over is `unknown` here and is
 * parsed at this boundary with the strict schemas below.
 *
 * Exactly one plugin may fill the slot: the hook names its one taker (`takers`), the kernel refuses any other plugin at build,
 * and a second taker of the one key is refused too, so no other plugin can pose as Tools.
 */

/** The longest time left a time-left command may report: ten years, in seconds. A larger number is not a time left. */
export const MAX_SECONDS_LEFT = 10 * 365 * 24 * 60 * 60;

/**
 * The seconds a time-left command printed, or `undefined`. STRICT: the whole output is one run of digits (one trailing
 * newline allowed), at most {@link MAX_SECONDS_LEFT}. A sentence, a float, a sign, two lines or an empty answer is "unknown",
 * and unknown is never read as "fine". The contributor reads its own command's output with this one rule.
 */
export function parseSecondsLeft(output: string): number | undefined {
  const text = output.endsWith('\n') ? output.slice(0, output.endsWith('\r\n') ? -2 : -1) : output;
  if (!/^[0-9]{1,9}$/u.test(text)) return undefined;
  const seconds = Number(text);
  return seconds <= MAX_SECONDS_LEFT ? seconds : undefined;
}

const oneLine = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u, 'must be one line with no control characters');

/** How long a tool's sign-in lasts: never, or the contributor's own text (echoed back, never read) and its length in ms. */
export const RenewalExpirySchema = z.union([
  z.literal('never'),
  z.strictObject({ every: oneLine(16), everyMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional() }),
]);
export type RenewalExpiry = z.infer<typeof RenewalExpirySchema>;

/** One installed tool as the refresher sees it: names, the rule, the time-left command and when it was last signed in. */
export const RenewalInstallSchema = z.strictObject({
  project: oneLine(200),
  tool: oneLine(100),
  install: oneLine(100),
  /** `aws · work`: what a warning and a row call it. */
  label: oneLine(300),
  /** The immutable revision this project selected, absent on an unversioned install. */
  packageRevision: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** Only an `ok` sign-in is watched. */
  signIn: z.enum(['needed', 'ok', 'skipped']),
  /** When it was last signed in (epoch ms). */
  signedInAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  expiry: RenewalExpirySchema,
  selfMaintaining: z.boolean(),
  /**
   * The command that prints the seconds left (argv, no shell), with the bounds Tools' own package gives it and no stricter: an
   * argument may hold a newline or a tab (a multi-line filter), and one row refused here would refuse the WHOLE list. It is never
   * shown or logged, and Tools compares it exactly with the selected package's own before it runs anything.
   */
  timeLeft: z.array(z.string().min(1).max(512)).min(1).max(32).optional(),
});
export type ToolRenewalInstall = z.infer<typeof RenewalInstallSchema>;

/** What the contributor lists: the installs, at most this many. */
export const MAX_RENEWAL_INSTALLS = 2_000;
export const RenewalListSchema = z.strictObject({ installs: z.array(RenewalInstallSchema).max(MAX_RENEWAL_INSTALLS) });
export type ToolRenewalList = z.infer<typeof RenewalListSchema>;

/** What the contributor answers to a time-left run: the seconds, or nothing (the run could not be read). */
export const TimeLeftAnswerSchema = z.strictObject({
  secondsLeft: z.number().int().min(0).max(MAX_SECONDS_LEFT).optional(),
});
export type ToolTimeLeftAnswer = z.infer<typeof TimeLeftAnswerSchema>;

/** One time-left run the refresher asks for: the install as listed, the run's own time and the absolute instant it must end by. */
export interface ToolTimeLeftRun {
  readonly install: ToolRenewalInstall;
  readonly timeoutMs: number;
  /** Absolute clock milliseconds: preparation and the child must fit before this run ends. */
  readonly deadlineMs: number;
}

/**
 * What the refresher asks of the plugin that owns installed tools. Both answers are `unknown`: Logins parses them with
 * {@link RenewalListSchema} and {@link TimeLeftAnswerSchema} and treats anything else as "nothing read".
 */
export interface ToolRenewalSource {
  list(): Promise<unknown>;
  timeLeft(run: ToolTimeLeftRun): Promise<unknown>;
}

/**
 * `logins.tool-renewals:<key>`: offered by Logins, provided by Tools and nobody else. With no provider the refresher has no
 * tool to renew.
 */
export const LoginsToolRenewals = defineHook('logins.tool-renewals', {
  mode: 'provide',
  key: z.literal('tools'),
  value: z.custom<ToolRenewalSource>(
    value =>
      typeof value === 'object' &&
      value !== null &&
      typeof (value as ToolRenewalSource).list === 'function' &&
      typeof (value as ToolRenewalSource).timeLeft === 'function',
  ),
  takers: ['tools'],
});

// ─── the reminder sender (W1-21) ──────────────────────────────────────────────────────────────────────────────────

/**
 * ONE REMINDER, as the sender is asked for it: the stable key the reminder is sent under (a repeat of the same key is
 * not sent twice) and the reference of the Request it is about. Names and ids only: no title, no body, no login name,
 * no time. What the owner's phone reads is the generic Request notice, which the sender owns.
 */
export const RequestReminderSchema = z.strictObject({ key: oneLine(200), request: oneLine(64) });
export type RequestReminder = z.infer<typeof RequestReminderSchema>;

/** What the sender answers: whether it sent one now (`false`: this key was already sent). Anything else is not an answer. */
export const ReminderOutcomeSchema = z.boolean();

/** What Logins asks of the plugin that sends the owner a reminder about an open Request. */
export interface RequestReminders {
  /** Resolves whether a reminder was sent now (`unknown` here: Logins parses it with {@link ReminderOutcomeSchema}). */
  remind(reminder: RequestReminder): Promise<unknown>;
}

/**
 * `logins.request-reminders:<key>`: offered by Logins, provided by Agenda and nobody else. Asking ahead (W1-21) leaves
 * its one reminder at 10 minutes to this sender, which Agenda fills with its own notification path. With no provider no
 * reminder is sent, as on a build without Agenda.
 */
export const LoginsRequestReminders = defineHook('logins.request-reminders', {
  mode: 'provide',
  key: z.literal('agenda'),
  value: z.custom<RequestReminders>(
    value => typeof value === 'object' && value !== null && typeof (value as RequestReminders).remind === 'function',
  ),
  takers: ['agenda'],
});
