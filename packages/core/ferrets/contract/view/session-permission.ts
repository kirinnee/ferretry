import { z } from 'zod';
import { OpenRecordedHarnessSchema } from '../records.ts';

/**
 * A HARNESS PERMISSION PROMPT, read off the agent's own pane.
 *
 * Claude Code and Codex both stop before a tool they have not been allowed to run and draw a numbered
 * choice list in their terminal — "Do you want to proceed? 1. Yes 2. Yes, and don't ask again for … 3.
 * No". Nothing moves until somebody picks one, and nothing else in the conversation says so. This is that
 * prompt as data: what the agent wants to do, and the exact choices the harness offered.
 *
 * Read from the pane, never invented: every option is a row the harness drew, numbered as it numbered
 * it. The daemon never answers one on its own — a person does, through
 * `POST /v1/sessions/:sessionId/permission`, and only while the pane still shows the very prompt they
 * saw (`id`).
 */

/** What a choice does, as far as its own words say. The words themselves are `label`. */
const PermissionOptionKindSchema = z.enum([
  /** Run this one call ("Yes", "Yes, proceed"). */
  'allow',
  /** Allow it and more like it — "don't ask again for …", "allow all edits during this session". */
  'allow-always',
  /** Refuse ("No", "No, and tell Claude what to do differently"). */
  'deny',
]);

const PermissionOptionSchema = z.strictObject({
  /** The digit the harness drew beside it, and the key that picks it. */
  number: z.number().int().min(1).max(9),
  /** The choice in the harness's own words, without its keyboard hint (`(y)`, `(shift+tab)`, `(esc)`). */
  label: z.string().min(1).max(300),
  kind: PermissionOptionKindSchema,
});

/** What the agent is asking to do, in one verb a sentence can be built on. */
const PermissionActionSchema = z.enum(['run', 'read', 'edit', 'create', 'fetch', 'use', 'exit-plan', 'other']);

/** The prompt's identity: a digest of everything a person decides on, so a changed prompt is a new id. */
const PermissionRequestIdSchema = z.string().regex(/^[0-9a-f]{16}$/u);

/** What every request carries, stored or served. */
const permissionRequestShape = {
  id: PermissionRequestIdSchema,
  /** The harness's registered family (`claude`, `codex`) or, for any other harness, its own key. */
  harness: OpenRecordedHarnessSchema,
  /** The harness's own name for the tool: `Bash`, `Read`, `Edit`, `Write`, `WebFetch`, an MCP tool… */
  tool: z.string().min(1).max(120),
  action: PermissionActionSchema,
  /** The command, path, URL or MCP call the prompt is about, when it names one. */
  what: z.string().min(1).max(500).optional(),
  /** The harness's explanation beside it — a command's description, Codex's `Reason:`. */
  detail: z.string().min(1).max(300).optional(),
  /** The question as the pane asks it. */
  question: z.string().min(1).max(300),
  options: z.array(PermissionOptionSchema).min(2).max(9),
};

const optionsAreNumbered = (request: { readonly options: readonly { readonly number: number }[] }): boolean =>
  request.options.every((option, index) => option.number === index + 1);

/**
 * The request AS STORED in a ferret's `state.json`: the ordinary shape, whatever the pane showed. Its hash is the file's, so
 * nothing is ever added to it for one screen (a stored field would rewrite every ferret's file and keep an older daemon
 * from reading them after a way back).
 */
export const StoredPermissionRequestSchema = z
  .strictObject({
    ...permissionRequestShape,
    /** The `number` of the option the harness's cursor is on — what Enter alone would pick. */
    selected: z.number().int().min(1).max(9),
  })
  .refine(optionsAreNumbered, { message: 'options are numbered 1..n in order' })
  .refine(request => request.selected <= request.options.length, { message: 'the selection is one of the options' });
export type StoredPermissionRequest = z.infer<typeof StoredPermissionRequestSchema>;

/**
 * The request as the pane READER returns it and the VIEW serves it (`GET /v1/ferrets/:ferretId/prompt`): the stored shape
 * plus what one look at the screen adds, which is never written to the file.
 */
export const PermissionRequestSchema = z
  .strictObject({
    ...permissionRequestShape,
    /** The `number` of the option the harness's cursor is on — what Enter alone would pick. Absent only for a blocked question: no cursor is drawn then. */
    selected: z.number().int().min(1).max(9).optional(),
    /**
     * Why the question cannot be answered NOW, when it cannot: `text-in-box` = the message box holds unsent text and the
     * harness will not take an answer (its Escape would go into the box). Absent for an ordinary question. Nothing is
     * pressed for a blocked one — not Yes, not No, not Escape — by the app, the Warden or the answer route. The daemon keeps
     * it in MEMORY, from its last look at the pane, and adds it to what it serves; it is never stored.
     */
    blockedBy: z.enum(['text-in-box']).optional(),
  })
  .refine(optionsAreNumbered, { message: 'options are numbered 1..n in order' })
  .refine(request => request.selected !== undefined || request.blockedBy !== undefined, {
    message: 'a question with no cursor read is only the blocked one',
  })
  .refine(request => request.selected === undefined || request.selected <= request.options.length, {
    message: 'the selection is one of the options',
  });
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

/**
 * A request as it is STORED, and whether the screen said its message box holds text. A question with no cursor drawn (the box
 * has the focus) is stored with row 1, the row Enter would pick; nothing is ever pressed for a blocked question, so the row
 * decides nothing. Pure and total.
 */
export function storedRequestOf(request: PermissionRequest): {
  readonly stored: StoredPermissionRequest;
  readonly blocked: boolean;
} {
  const { blockedBy, selected, ...rest } = request;
  return { stored: { ...rest, selected: selected ?? 1 }, blocked: blockedBy !== undefined };
}
