import { defineState, policyRef } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { rawTextMayHold, valueMayHoldCredential } from '@ferretry/std/credential-words';
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import { z } from 'zod';
import { ProjectIdSchema } from './wire.ts';

/**
 * "COPY SETTINGS TO…" (Projects design, "Same project elsewhere"): one machine's settings files for a project, sent to the
 * same project on another machine, which HOLDS them until its owner confirms.
 *
 * Nothing here is synced and nothing is applied by itself. The sender's app reads the files through the config routes the
 * daemon already serves, drops any file that may hold a credential, and puts the rest on the other machine as a pending
 * proposal. The other machine checks them again (it trusts nobody's check), keeps one proposal per project, and applies
 * nothing: its owner reads a diff and applies through the ordinary config-file write, where a loosening is held as ever.
 *
 * WHAT TRAVELS: the two files a project owns on a machine, by the name they have on the sender: `projects/<id>.yaml`
 * (defaults, setup, merge consent, merge order) and `loop-projects/<id>.yaml` (the loop and review rules). WHAT NEVER DOES:
 * the GitHub account choice (it lives in the registry, and accounts are per machine), the board, and any secret value —
 * a `${secret:NAME}` pointer travels as the pointer it is, and the name is looked up on the other machine.
 */

/** The collections under `config/` whose item is named by a project's id, and that a copy carries. */
export const COPYABLE_SETTINGS = ['projects', 'loop-projects'] as const;
export const CopyableSettingSchema = z.enum(COPYABLE_SETTINGS);
export type CopyableSetting = z.infer<typeof CopyableSettingSchema>;

/** The path of one project's file in `collection`, as the config routes name it (`<collection>/<project id>.yaml`). */
export const copyableSettingPath = (collection: CopyableSetting, projectId: string): string =>
  `${collection}/${projectId}.yaml`;

/** One file a settings file may be: far over what a project's settings are (a few hundred bytes), far under a body limit. */
export const MAX_COPY_FILE_CHARS = 8 * 1024;
/** A machine's name, as the owner knows it. */
export const MAX_COPY_FROM_CHARS = 80;
/** How many projects may wait for the owner at once on one machine. */
export const MAX_PENDING_COPIES = 128;

const hasNoControl = (value: string): boolean => !/\p{Cc}/u.test(value);

export const SettingsCopyFileSchema = z.strictObject({
  collection: CopyableSettingSchema,
  text: z.string().min(1).max(MAX_COPY_FILE_CHARS),
});
export type SettingsCopyFile = z.infer<typeof SettingsCopyFileSchema>;

const filesOfOneEach = (files: readonly SettingsCopyFile[]): boolean =>
  new Set(files.map(file => file.collection)).size === files.length;

/** `PUT /v1/projects/:id/settings-proposal`: who it is from (a name for the person to read) and the files. */
export const SettingsCopyRequestSchema = z.strictObject({
  from: z.string().trim().min(1).max(MAX_COPY_FROM_CHARS).refine(hasNoControl, 'a name has no control character'),
  files: z.array(SettingsCopyFileSchema).min(1).max(COPYABLE_SETTINGS.length).refine(filesOfOneEach, 'each file once'),
});
export type SettingsCopyRequest = z.infer<typeof SettingsCopyRequestSchema>;

/** What a machine holds for one project until its owner applies or discards it. */
export const SettingsProposalSchema = z.strictObject({
  from: SettingsCopyRequestSchema.shape.from,
  receivedAt: InstantSchema,
  files: SettingsCopyRequestSchema.shape.files,
});
export type SettingsProposal = z.infer<typeof SettingsProposalSchema>;

/** `GET /v1/projects/:id/settings-proposal`: the held proposal, or none. */
export const SettingsProposalAnswerSchema = z.strictObject({ proposal: SettingsProposalSchema.nullable() });
export type SettingsProposalAnswer = z.infer<typeof SettingsProposalAnswerSchema>;

/** `state/projects/settings-proposals.json`: one proposal per project, oldest first. */
export const SETTINGS_PROPOSALS_FORMAT = 1;
export const SettingsProposalsFileSchema = z.strictObject({
  format: z.literal(SETTINGS_PROPOSALS_FORMAT),
  proposals: z
    .array(z.strictObject({ project: ProjectIdSchema, proposal: SettingsProposalSchema }))
    .max(MAX_PENDING_COPIES),
});
export type SettingsProposalsFile = z.infer<typeof SettingsProposalsFileSchema>;

export const SETTINGS_PROPOSALS_STATE = defineState({
  name: 'project-settings-proposals',
  path: 'settings-proposals.json',
  store: 'json',
  format: SETTINGS_PROPOSALS_FORMAT,
  schema: SettingsProposalsFileSchema,
  // 128 projects, two files of 8 K characters each, and JSON's own escaping.
  maxBytes: 8 * 1024 * 1024,
});

/** Audit kinds (the project id only, never a file's text). */
export const PROJECT_SETTINGS_PROPOSED_AUDIT = policyRef('audit', 'project.settings-proposed');
export const PROJECT_SETTINGS_PROPOSAL_CLEARED_AUDIT = policyRef('audit', 'project.settings-proposal-cleared');

/** Why a file is not carried, in words that never repeat a value. */
export const COPY_REFUSED_UNREADABLE = 'it is not a settings file this machine can read, so it is not sent';
export const COPY_REFUSED_CREDENTIAL =
  'it may hold a credential (a key or token), so it is not sent. Use a ${secret:NAME} pointer instead';
export const COPY_REFUSED_SETUP = 'its YAML anchors prevent keeping setup on its own machine, so it is not sent';

/**
 * Whether a settings text is one a copy may carry: `undefined` when it is, else the sentence saying why not. A text that
 * does not read as YAML is refused (nothing in it can be judged), and one a credential check would cut is refused whole:
 * both ends ask this one question, so a file the sender kept is never one the receiver would have refused, and a sender
 * that skipped the question is still refused where it lands.
 */
export const copyRefusal = (text: string): string | undefined => {
  const read = readConfigText(text);
  if (!read.ok) return COPY_REFUSED_UNREADABLE;
  const mayHold = valueMayHoldCredential(read.read.value) || rawTextMayHold(text);
  if (mayHold) return COPY_REFUSED_CREDENTIAL;
  try {
    carriedText(text);
    return undefined;
  } catch {
    return COPY_REFUSED_SETUP;
  }
};

/**
 * A file as a copy carries it. The project's `setup` (when its setup was finished) stays on the machine that finished it:
 * the receiving machine keeps its own setup. Every other key, and every comment, is as it was. A text that is not a mapping,
 * or has no `setup`, is returned unchanged. Call `copyRefusal` first: removing a referenced anchor is refused there.
 */
export const carriedText = (text: string): string => {
  const read = readConfigText(text);
  if (!read.ok) return text;
  const value = read.read.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('setup' in value)) return text;
  return setConfigKey(text, 'setup', undefined);
};

/** Whether a carried text says nothing at all (a file that held only `setup`): there is nothing to send. */
export const carriesNothing = (text: string): boolean => {
  const read = readConfigText(text);
  const value = read.ok ? read.read.value : undefined;
  return value === null || value === undefined || (typeof value === 'object' && Object.keys(value).length === 0);
};
