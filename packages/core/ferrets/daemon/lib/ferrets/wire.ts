import { ApiError } from '@ferretry/kernel/contract';
import { z } from 'zod';
import {
  FerretIdSchema,
  ConversationSourceSchema,
  FerretNameSchema,
  FerretRoleSchema,
  FerretTagSchema,
  FerretTitleSchema,
  HarnessKeySchema,
  LoginNameSchema,
  MAX_FERRET_TAGS,
  PackIdSchema,
  RuntimeNameSchema,
  type StartOptions,
  StartOptionsSchema,
  type StartRequest,
} from '../../../contract/index.ts';

/**
 * The bodies of `POST /v1/ferrets` and `POST /v1/ferrets/:id/rename`, parsed strictly at the boundary. A body may name
 * a parent (today's `fy start --parent`): the route keeps it for a person and replaces it for a ferret, whose start is
 * always its own helper (today's `lineageOf`).
 *
 * A start carries today's start fields FLAT, as today's wire did (`model`, `label`, `intervalSeconds`, …); they are
 * gathered into the request's `options` ({@link StartOptionsSchema}). Today's task-title field was `name`; in Ferrets
 * `name` is the ferret's first name, so the title travels as `title`.
 */
const StartIdentitySchema = z.strictObject({
  name: FerretNameSchema.optional(),
  parent: FerretIdSchema.optional(),
  pack: PackIdSchema.optional(),
  role: FerretRoleSchema.optional(),
  harness: HarnessKeySchema.optional(),
  harnessConversation: z.string().min(1).max(256).optional(),
  conversationSource: ConversationSourceSchema.optional(),
  runtime: RuntimeNameSchema.optional(),
  login: LoginNameSchema.optional(),
  /** Optional on the wire so a start without one is refused with today's sentence, not a schema issue list. */
  folder: z.string().min(1).max(4_096).optional(),
  prompt: z.string().max(200_000).optional(),
  /** `fy start --detach`: answer once the ferret is recorded, launch in the background (a request fact, never stored). */
  detach: z.boolean().optional(),
  /** No lead: the owner's start is one already, a ferret's waits for the owner's yes (docs/pack-mode.md). */
  topLevel: z.literal(true).optional(),
});

/** The wire names the task as `task`; the stored start option uses `card`. */
const StartBodySchema = z
  .strictObject({
    ...StartIdentitySchema.shape,
    ...StartOptionsSchema.omit({ card: true }).shape,
    task: StartOptionsSchema.shape.card,
  })
  .superRefine((value, context) => {
    // Today's start was a union on `mode`: `auto` carries a prompt, `interactive` may start bare.
    if (value.mode === 'auto' && (value.prompt === undefined || value.prompt.trim() === ''))
      context.addIssue({ code: 'custom', message: 'an auto start needs a prompt', path: ['prompt'] });
    // Today's `fy new` refinement: `--auto` picks the runtime.
    if (value.auto === true && value.runtime !== undefined)
      context.addIssue({ code: 'custom', message: '--auto picks the runtime; do not name one', path: ['runtime'] });
    if (value.auto === true && value.login !== undefined)
      context.addIssue({ code: 'custom', message: '--auto picks the login too; do not name one', path: ['login'] });
  });

/** A tag as it is typed: its one spelling is made first (lowercase, a space between two words is a hyphen), then it is held to the grammar. */
const TypedTagSchema = z
  .string()
  .transform(text => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '-'))
  .pipe(FerretTagSchema);

const TagsChangeSchema = z
  .strictObject({
    add: z.array(TypedTagSchema).max(MAX_FERRET_TAGS).optional(),
    remove: z.array(TypedTagSchema).max(MAX_FERRET_TAGS).optional(),
  })
  .superRefine(({ add = [], remove = [] }, context) => {
    if (add.length + remove.length === 0)
      context.addIssue({ code: 'custom', message: 'name a tag to add or to remove' });
    const both = add.find(tag => remove.includes(tag));
    if (both !== undefined) context.addIssue({ code: 'custom', message: `${both} is both added and removed` });
  });

/** What a ferret is called: its name, its title and its tags. A daemon that does not know `tags` refuses the body, and says so. */
const RenameBodySchema = z
  .strictObject({
    name: FerretNameSchema.optional(),
    title: FerretTitleSchema.optional(),
    tags: TagsChangeSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.name === undefined && value.title === undefined && value.tags === undefined)
      context.addIssue({ code: 'custom', message: 'name, title or tags is required' });
    // Two stores: one body never leaves half of itself done.
    if (value.tags !== undefined && (value.name !== undefined || value.title !== undefined))
      context.addIssue({ code: 'custom', message: 'tags are changed on their own, without a name or a title' });
  });
type RenameBody = z.infer<typeof RenameBodySchema>;

/** Today's `StopSessionRequestSchema`. */
const StopBodySchema = z.strictObject({ reason: z.string().min(1).optional() });

/** Today's `ResumeSessionRequestSchema`. */
const ResumeBodySchema = z
  .strictObject({ message: z.string().min(1).optional(), firstMessage: z.literal(true).optional() })
  .refine(body => body.message === undefined || body.firstMessage === undefined, {
    message: 'send its first message, or one of your own, not both',
  });

const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    // The sentence names each failing path and why, never the submitted value (as the kernel's `parseValue` does), so a
    // caller is told WHICH field was refused (a malformed attachment, say) rather than only that something was.
    const detail = parsed.error.issues
      .map(issue => `${issue.path.length === 0 ? 'body' : issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new ApiError(
      400,
      `the request body is not valid — ${detail}`,
      'invalid_request',
      parsed.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
    );
  }
  return parsed.data;
};

/** Today's sentence for a start that names no folder. */
const START_NEEDS_FOLDER = 'a start must name the absolute working directory to run in';

const OPTION_KEYS: ReadonlySet<string> = new Set(Object.keys(StartOptionsSchema.shape));

/** Whether a body that {@link parseStartBody} took asks for a start with no lead. */
export const asksTopLevel = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'topLevel' in value && value.topLevel === true;

export const parseStartBody = (value: unknown): Omit<StartRequest, 'by'> => {
  const identity: Record<string, unknown> = {};
  const options: Record<string, unknown> = {};
  const body = parse(StartBodySchema, value);
  // Today's `start`: a start with no working directory would run the agent wherever the daemon happens to be, which is
  // never what a caller meant (400 `invalid_request`).
  if (body.folder === undefined) throw new ApiError(400, START_NEEDS_FOLDER, 'invalid_request');
  const { task, topLevel: _topLevel, ...named } = body;
  for (const [key, field] of Object.entries({ ...named, ...(task === undefined ? {} : { card: task }) }))
    if (field !== undefined) (OPTION_KEYS.has(key) ? options : identity)[key] = field;
  return {
    ...(identity as Omit<StartRequest, 'by' | 'options'>),
    ...(Object.keys(options).length === 0 ? {} : { options: options as StartOptions }),
  };
};

export const parseRenameBody = (value: unknown): RenameBody => parse(RenameBodySchema, value);

export const parseStopBody = (value: unknown): { readonly reason?: string } => parse(StopBodySchema, value);

export const parseResumeBody = (value: unknown): { readonly message?: string; readonly firstMessage?: true } =>
  parse(ResumeBodySchema, value);
