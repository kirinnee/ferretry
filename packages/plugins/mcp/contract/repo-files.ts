/**
 * What a repository's own harness files may run, and the one approval that lets it (docs/repo-trust.md).
 *
 * The rule is the catalog's, carried to harness level: a repository file changes nothing but what the owner approved. The files
 * are Claude's `.claude/settings.json` and `.claude/settings.local.json` (hooks, env, status line, helper commands) and Codex's
 * `.codex/rules/*.rules` (rules that let a command run outside the sandbox). Each thing in them is an entry shown IN FULL; the
 * approval is kept with a SHA-256 of exactly those entries, so any change asks again, with a "what changed" section.
 */
import { z } from 'zod';

/**
 * What an entry is: a hook command, an environment variable, a command a setting runs, a Codex rule file, or a script of the
 * repository one of those commands runs (its content is part of what was approved, so a changed script asks again).
 */
export const RepoFileKindSchema = z.enum(['hook', 'env', 'command', 'rule', 'script']);
export type RepoFileKind = z.infer<typeof RepoFileKindSchema>;

/** One thing a repository file would make the harness run or set, as the file holds it (values masked for the Vault on display). */
export const RepoFileEntrySchema = z.strictObject({
  /** The file it is in, relative to the ferret's folder (`.claude/settings.json`). */
  file: z.string().min(1).max(256),
  kind: RepoFileKindSchema,
  /** Where in the file: `hooks.PreToolUse[0] · Bash`, `env.NAME`, `statusLine`, the rule file's name. */
  label: z.string().min(1).max(512),
  /** The command, value or rule text in full. */
  text: z.string().max(65_536),
});
export type RepoFileEntry = z.infer<typeof RepoFileEntrySchema>;

/** Where an entry is, without what it says: the place of something approved or removed. */
export const RepoFileRefSchema = z.strictObject({
  file: z.string().min(1).max(256),
  kind: RepoFileKindSchema,
  label: z.string().min(1).max(512),
});
export type RepoFileRef = z.infer<typeof RepoFileRefSchema>;

/** One approved entry as it is KEPT: its place and a SHA-256 of its text, never the text (a command or a variable may hold a value). */
export const RepoFileBaselineSchema = RepoFileRefSchema.extend({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/u) });
export type RepoFileBaseline = z.infer<typeof RepoFileBaselineSchema>;

/**
 * What an approval is kept as: the digest and a scrubbed baseline (place and fingerprint of every entry it covered), enough for
 * the "what changed" section to say what was added, removed or rewritten, and no more. The state file holds no command and no value.
 */
export const RepoFilesApprovalSchema = z.strictObject({
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  entries: z.array(RepoFileBaselineSchema).max(2048),
  at: z.iso.datetime({ offset: true }),
});
export type RepoFilesApprovalRecord = z.infer<typeof RepoFilesApprovalSchema>;

/** A ferret whose start was refused until its repository's files are approved: what it waits for, and the ask that tells the owner. */
export const RepoFilesWaitingSchema = z.strictObject({
  /** `<claude|codex>\n<repository key>`: the approval that will let it start. */
  key: z.string().min(1).max(4096),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  /** The agenda ask raised for it (absent when Asks was not reachable). */
  ask: z.string().min(1).max(128).optional(),
});
export type RepoFilesWaiting = z.infer<typeof RepoFilesWaitingSchema>;
export type RepoFilesApproval = z.infer<typeof RepoFilesApprovalSchema>;

/** Where a ferret's repository files stand. `none`: nothing to approve. `unreadable`: a file the daemon cannot read (fails closed). */
export const RepoFilesStateSchema = z.enum(['none', 'approved', 'pending', 'changed', 'unreadable']);
export type RepoFilesState = z.infer<typeof RepoFilesStateSchema>;

/** What changed since the approval: entries added, entries gone (place only), and entries rewritten (as they read now). */
export const RepoFilesChangesSchema = z.strictObject({
  added: z.array(RepoFileEntrySchema).max(2048).readonly(),
  removed: z.array(RepoFileRefSchema).max(2048).readonly(),
  changed: z.array(RepoFileEntrySchema).max(2048).readonly(),
});
export type RepoFilesChanges = z.infer<typeof RepoFilesChangesSchema>;

export const RepoFilesReadSchema = z.strictObject({
  state: RepoFilesStateSchema,
  /** The ferret's folder, whose files these are. */
  folder: z.string().min(1),
  /** Everything the harness would read there that runs or allows something, in full. */
  entries: z.array(RepoFileEntrySchema).max(2048).readonly(),
  /** The SHA-256 of the entries: what an approval carries back. Absent for `none` and `unreadable`. */
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  /** Only for `changed`: what differs from what was approved. */
  changes: RepoFilesChangesSchema.optional(),
  /** What is OFF for this ferret now, in one line (absent when nothing is). */
  line: z.string().max(1024).optional(),
  /** Part of what runs matches a stored secret and is masked on screen. */
  warning: z.string().max(512).optional(),
});
export type RepoFilesRead = z.infer<typeof RepoFilesReadSchema>;

/**
 * What approving harness files does NOT do, said wherever an approval is asked for (the refusal, the review): it trusts nothing
 * else. A Claude ferret loads the repository's own skills, agents and commands only while an approval of one of its MCP servers
 * (this branch, every branch, or an allowlisted organization; W1c) covers it — never because these files were approved, and never
 * because a Codex ferret's rules were (docs/repo-trust.md).
 */
export const REPO_FILES_CONTENT_BOUNDARY =
  "Approving these files does not trust the repository's own skills, agents and commands: a Claude ferret loads those only while one of its MCP servers is approved.";

/**
 * The list an ask carries as its `context`: one line per entry, `- <file> › <label>: <text>`. The daemon writes it when it raises the
 * ask and the ask's page writes it again from a live read, so the page can say that the files changed since: ONE function, so the
 * two never disagree about the shape.
 */
export const repoFilesContextOf = (entries: readonly Pick<RepoFileEntry, 'file' | 'label' | 'text'>[]): string =>
  entries.map(entry => `- ${entry.file} › ${entry.label}: ${entry.text}`).join('\n');

export const RepoFilesApproveRequestSchema = z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/u) });
export type RepoFilesApproveRequest = z.infer<typeof RepoFilesApproveRequestSchema>;

export const RepoFilesApprovedSchema = z.strictObject({
  approval: z.literal('approved'),
  changed: z.boolean(),
  /** How many ferrets that were refused for these files were started again. */
  resumed: z.number().int().min(0),
});
export type RepoFilesApproved = z.infer<typeof RepoFilesApprovedSchema>;
