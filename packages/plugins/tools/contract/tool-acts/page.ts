/**
 * THE PAGE'S WORDS (point 129): what the Tools page of a project reads and writes for a tool with a login. Only Off and Ask me are
 * offered for a row that can never be On, and the page shows only what the daemon says a row may be.
 */
import { z } from 'zod';
import { ACT_KINDS, type ActKind } from './kinds.ts';
import { loosestOf, ROW_SETTINGS, type RowSetting } from './rows.ts';

const Setting = z.enum(ROW_SETTINGS);
const Kind = z.enum(ACT_KINDS);

/** A yes that lasts, as the page lists it: the sentence, and its id for taking it back. */
export const AllowedNowSchema = z.strictObject({
  id: z.string().min(1).max(64),
  /** "Changes on garden (prod.example:6443) · 2 times left · this ferret". */
  text: z.string().min(1).max(600),
});
export type AllowedNow = z.infer<typeof AllowedNowSchema>;

export const ToolActsRowSchema = z.strictObject({
  kind: Kind,
  /** What the row stands at now (a row nobody touched stands at its start value). */
  setting: Setting,
  /** What the row may be set to: a row that can never be On has no On. */
  choices: z.array(Setting).min(1).max(3),
});
export type ToolActsRow = z.infer<typeof ToolActsRowSchema>;

export const ToolActsInstallSchema = z.strictObject({
  tool: z.string().min(1).max(64),
  install: z.string().min(1).max(64),
  /** The program the rows are about (kubectl, argocd, …). */
  program: z.string().min(1).max(64),
  rows: z.array(ToolActsRowSchema).length(ACT_KINDS.length),
  allowed: z.array(AllowedNowSchema).max(200),
});
export type ToolActsInstall = z.infer<typeof ToolActsInstallSchema>;

export const ToolActsAnswerSchema = z.strictObject({
  installs: z.array(ToolActsInstallSchema).max(200),
  /** Said once on the page: what Ferretry sees and what it does not. */
  scope: z.string().min(1).max(400),
});
export type ToolActsAnswer = z.infer<typeof ToolActsAnswerSchema>;

export const ToolActsSetRequestSchema = z.strictObject({
  project: z.string().min(1).max(512).optional(),
  tool: z.string().min(1).max(64),
  install: z.string().min(1).max(64),
  kind: Kind,
  setting: Setting,
});
export type ToolActsSetRequest = z.infer<typeof ToolActsSetRequestSchema>;

export const ToolActsSetAnswerSchema = z.strictObject({ ok: z.literal(true) });

export const ToolActsTakeBackRequestSchema = z.strictObject({ id: z.string().min(1).max(64) });
export const ToolActsTakeBackAnswerSchema = z.strictObject({ ok: z.boolean() });

/** The choices a row offers: Off and Ask me, and On only where it can be. */
export const choicesOf = (kind: ActKind): readonly RowSetting[] =>
  loosestOf(kind) === 'on' ? ['off', 'ask', 'on'] : ['off', 'ask'];

export const ACTS_SCOPE_SENTENCE =
  'Ferretry sees only what runs through its tools. A command typed outside them, a command run through another program or script, or a tool with no login here is not seen.';
