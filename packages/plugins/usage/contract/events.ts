import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { LoginIdSchema } from './ids.ts';

/** Wake-ups, published after the write landed. The truth is `UsageApi`; none is relied on. */
export const LoginPaused = defineEvent(
  'usage.login-paused',
  z.strictObject({
    login: LoginIdSchema,
    level: z.enum(['over_trigger', 'over_hard']),
    period: z.enum(['daily', 'weekly']),
  }),
);
export const LoginResumed = defineEvent('usage.login-resumed', z.strictObject({ login: LoginIdSchema }));
/**
 * The figures of something a usage page is showing moved. Carries NO ferret id and nothing else: a page that hears it asks its own
 * tagged read ("has it changed?"), which is cheap when it is not its ferret that moved. Sent at most once per 2.5 s for the whole
 * machine, and only while some usage page read in the last 90 s.
 */
export const FiguresChanged = defineEvent('usage.figures-changed', z.strictObject({}));
/** The insights index took a finished ferret's row, or was rebuilt. */
export const InsightsChanged = defineEvent('usage.insights-changed', z.strictObject({}));
/** What the Insights and figures pages hear about: the events the manifest publishes for them. */
export const INSIGHTS_EVENTS = [InsightsChanged, FiguresChanged] as const;

/**
 * A login passed its hard limit: its ferrets were stopped (or none was running) and the owner is to be told once per
 * period. `ref` is stable per login and period start, so whoever lists what needs the owner (Agenda) never lists it
 * twice. Usage raises the owner's one notice itself (an Asks notice under that `ref`) and publishes this so the
 * Warden can tell each stopped ferret's lead; it moves no ferret to another login.
 */
export const BudgetReached = defineEvent(
  'usage.budget-reached',
  z.strictObject({
    ref: z.string().min(1),
    login: LoginIdSchema,
    period: z.enum(['daily', 'weekly']),
    ferret: z.string().min(1),
    title: z.string().min(1),
    summary: z.string().min(1),
    body: z.string().min(1),
    /** The hard limit in words (`$50`) and when the period resets, in the owner's zone: what a lead is told. */
    limit: z.string().min(1),
    resets: z.string().min(1),
    /** The ferrets it stopped (ids and names), so each one's lead is told once. Empty: none was running. */
    stopped: z.array(z.strictObject({ id: z.string().min(1), name: z.string().min(1) })),
  }),
);
