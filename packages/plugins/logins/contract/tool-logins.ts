import { HarnessKeySchema, type HarnessKey } from '@ferretry/core-ferrets/contract';
import { defineConfig, defineHook, type SharedCredential } from '@ferretry/kernel/contract';
import { NonEmptyStringSchema, type Result } from '@ferretry/std';
import { z } from 'zod';
import { configDef } from './config-def.ts';
import { LOGIN_NAME, LoginDisabledFileSchema, LoginIdSchema } from './wire.ts';

/**
 * AN OWN ACCOUNT OF A TOOL THAT SIGNS IN BY ITSELF (Kiro): a name, a tool, and a folder the tool's own program writes its sign-in into.
 * Ferretry reads nothing in that folder and copies nothing out of it.
 *
 * It is NOT a login file and never stands in `LoginsApi.list()`: whatever goes over the logins to move a ferret, renew, measure or choose
 * cannot meet one of these. A person chooses it at a runtime, and nothing else ever does.
 */
const ToolLoginFileSchema = z.strictObject({
  harness: HarnessKeySchema,
  /** The name a person gave it. The file's name stays its id. */
  label: z.string().trim().min(1).max(80).optional(),
  disabled: LoginDisabledFileSchema.optional(),
  /** Set by a copy of a setup: the computer the name came from. Its sign-in never travels. */
  clonedFrom: NonEmptyStringSchema.optional(),
});
export type ToolLoginFile = z.infer<typeof ToolLoginFileSchema>;

/** Whether an edit switches an account on, or on sooner, than the version before it. */
const switchedOnSooner = (before: ToolLoginFile, after: ToolLoginFile): boolean => {
  if (before.disabled === undefined) return false;
  if (after.disabled === undefined) return true;
  const { until } = after.disabled;
  return (
    until !== undefined &&
    (before.disabled.until === undefined || Date.parse(until) < Date.parse(before.disabled.until))
  );
};

/**
 * What waits for the owner: an account taken away (its name is then free for another one), given to another tool, or switched on again.
 * A NEW file opens nothing: its folder is empty until a person signs in.
 */
export const toolLoginLoosens = (
  before: ToolLoginFile | undefined,
  after: ToolLoginFile | undefined,
  place?: { readonly name?: string },
): readonly string[] => {
  if (before === undefined) return [];
  const who = place?.name === undefined ? 'an account' : `the account "${place.name}"`;
  if (after === undefined) return [`${who} is taken away, so its name is free for another account`];
  return [
    ...(after.harness === before.harness ? [] : [`${who} now belongs to another tool`]),
    ...(switchedOnSooner(before, after) ? [`${who} is switched on again, so ferrets can spend it`] : []),
  ];
};

/** `config/tool-logins/<id>.yaml`. */
export const TOOL_LOGINS_CONFIG = configDef(
  defineConfig<ToolLoginFile>({
    collection: 'tool-logins',
    name: LOGIN_NAME,
    schema: ToolLoginFileSchema,
    axis: 'configure',
    loosens: toolLoginLoosens,
  }),
);

/** One own account as a start asks about it: read from its file at the call. */
export interface ToolLogin {
  readonly id: string;
  readonly harness: HarnessKey;
  readonly label?: string;
}

/**
 * What Logins asks the tool's own plugin about an account, by its id alone: is it signed in, and "let go of it" before its folder is
 * removed (a sign-in that runs is ended first). `refusal`: why this computer takes no own accounts of the tool, in one sentence.
 */
export interface ToolSignIn {
  refusal(): string | undefined;
  signedIn(login: string): Promise<'yes' | 'no' | 'unknown'>;
  /** What the tool said last, without running it (`undefined`: it was never asked, so it is asked now, for the next one who looks). */
  lastSaid(login: string): 'yes' | 'no' | 'unknown' | undefined;
  release(login: string): Promise<void>;
}

/** The tools that may take own accounts: each one's plugin fills the slot under its own key. */
export const OWN_ACCOUNT_TOOLS = ['kiro'] as const;

/** `logins.tool-sign-in:<harness key>`: offered by Logins, filled by that tool's own plugin and nobody else. */
export const LoginsToolSignIn = defineHook('logins.tool-sign-in', {
  mode: 'provide',
  key: z.enum(OWN_ACCOUNT_TOOLS),
  value: z.custom<ToolSignIn>(
    value =>
      typeof value === 'object' &&
      value !== null &&
      typeof (value as ToolSignIn).signedIn === 'function' &&
      typeof (value as ToolSignIn).release === 'function' &&
      typeof (value as ToolSignIn).refusal === 'function',
  ),
  takers: OWN_ACCOUNT_TOOLS,
});

/** An account's sign-in as the kernel lends it: the file, and the ones that must stand beside it, by name. Each is linked once. */
export interface LentSignIn {
  readonly credential: SharedCredential;
  readonly files: Readonly<Record<string, SharedCredential>>;
}
/** What {@link LoginsApi.toolLoginCredential} answers: the account's sign-in, or one sentence. */
export type ToolLoginCredential = Result<LentSignIn, string>;

/** `GET /v1/logins/tool`, one account: never where its folder is. */
const ToolLoginViewSchema = z.strictObject({
  id: LoginIdSchema,
  harness: HarnessKeySchema,
  /** The tool as a person reads it. */
  tool: NonEmptyStringSchema,
  /** Left out for a caller who may not read a login's email either: a person may have typed one. */
  label: NonEmptyStringSchema.optional(),
  disabled: z
    .strictObject({ reason: NonEmptyStringSchema.optional(), until: NonEmptyStringSchema.optional() })
    .optional(),
  /** The tool's own yes or no, asked now. */
  signedIn: z.enum(['yes', 'no', 'unknown']),
  /** The runtimes on it, by name. Absent: nobody could say. */
  usedBy: z.array(NonEmptyStringSchema).readonly().optional(),
  clonedFrom: NonEmptyStringSchema.optional(),
  /** Why no ferret starts on it now, with what to do next. Absent: one can. */
  problem: NonEmptyStringSchema.optional(),
});
export type ToolLoginView = z.infer<typeof ToolLoginViewSchema>;

export const ToolLoginListSchema = z.strictObject({
  toolLogins: z.array(ToolLoginViewSchema).readonly(),
  /** The tools that take own accounts. `refused`: not on this computer, and why. */
  tools: z
    .array(
      z.strictObject({
        harness: HarnessKeySchema,
        tool: NonEmptyStringSchema,
        refused: NonEmptyStringSchema.optional(),
      }),
    )
    .readonly(),
});
export type ToolLoginList = z.infer<typeof ToolLoginListSchema>;

/** `POST /v1/logins/tool`: an empty slot with a name. */
export const ToolLoginAddSchema = z.strictObject({
  id: LoginIdSchema,
  harness: HarnessKeySchema,
  label: z.string().trim().min(1).max(80).optional(),
});
export type ToolLoginAdd = z.infer<typeof ToolLoginAddSchema>;
/** The code of the refusal when a ferret that is kept here was on an earlier account of this id: the next free id is asked for instead. */
export const TOOL_LOGIN_USED = 'tool_login_used';
/** `PATCH /v1/logins/tool/:loginId`: `null` takes the label away. */
export const ToolLoginEditSchema = z
  .strictObject({ label: z.string().trim().min(1).max(80).nullable().optional(), disabled: z.boolean().optional() })
  .refine(edit => edit.label !== undefined || edit.disabled !== undefined, { message: 'name a label or disabled' });
export type ToolLoginEdit = z.infer<typeof ToolLoginEditSchema>;
/** One own account as a copy of a setup carries it: a name for an empty slot. Its sign-in never travels, and neither does its switch. */
export const ToolLoginSlotSchema = z.strictObject({
  id: LoginIdSchema,
  harness: HarnessKeySchema,
  label: z.string().trim().min(1).max(80).optional(),
});
export type ToolLoginSlot = z.infer<typeof ToolLoginSlotSchema>;

/** What a change answers. `folderStays`: the account is gone, but its folder could not be deleted. */
export const ToolLoginChangedSchema = z.strictObject({
  id: LoginIdSchema,
  change: z.enum(['added', 'edited', 'removed']),
  folderStays: z.literal(true).optional(),
});
export type ToolLoginChanged = z.infer<typeof ToolLoginChangedSchema>;

/**
 * Said once, above the sign-in button, when a SECOND account of the same tool is added: whose rules apply. The maker's own words
 * stand behind the link.
 */
export const TOOL_LOGIN_RULES: Readonly<
  Record<
    (typeof OWN_ACCOUNT_TOOLS)[number],
    { readonly words: string; readonly link: string; readonly linkWords: string }
  >
> = {
  kiro: {
    words:
      'This account follows AWS’s rules, not ours. A second account to get around a limit is not allowed. Ferretry never switches accounts for you.',
    link: 'https://aws.amazon.com/agreement/',
    linkWords: 'Read AWS’s rules',
  },
};

// Every refusal names the account and ends with what to do next.
const OTHER_WAY = 'or choose another account at the runtime';
export const toolLoginSignedOut = (tool: string, id: string): string =>
  `The ${tool} account ${id} is not signed in. Sign in to ${id} in Settings, Logins, ${OTHER_WAY}`;
export const toolLoginUnknown = (tool: string, id: string): string =>
  `${tool} did not say whether the account ${id} is signed in. Start it again; if it stays so, sign in to ${id} in Settings, Logins, ${OTHER_WAY}`;
export const toolLoginOff = (tool: string, id: string, until?: string): string =>
  `The ${tool} account ${id} is switched off${until === undefined ? '' : ` until ${until}`}. Switch it on in Settings, Logins, ${OTHER_WAY}`;
export const toolLoginMissing = (tool: string, id: string): string =>
  `There is no ${tool} account ${id} on this computer. Choose another account at the runtime, or add one in Settings, Logins`;
export const toolLoginTwice = (tool: string, id: string): string =>
  `The ${tool} account ${id} has the same name as another login here. Remove one of the two in Settings, Logins, ${OTHER_WAY}`;
/** Its folder is not only its own: a link, or a second name on the disk, would spend somebody else's sign-in. */
export const toolLoginFolderNotOwn = (tool: string, id: string): string =>
  `The folder of the ${tool} account ${id} is not only its own (there is a link in it), so nothing starts on it. Remove ${id} in Settings, Logins, and add it again, ${OTHER_WAY}`;
