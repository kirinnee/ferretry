/**
 * A DESIGN: what a Discovery puts out when the matter is large. Many pages in groups that say how it shall be and why, with their pictures.
 * It has its own versions and its own yes, and the spec (one precise page) is written after that yes. A small task has none.
 *
 * It lives in a store of its own (`contract/designs-db.ts`), never in the task's row: that row is read strictly, so a field there would make an
 * older Ferretry refuse the whole task. A page and a picture is a PART, named by the sha-256 of its bytes: a version is a list of parts that is
 * written once and never again, so what a person reads and approves cannot change under them.
 */
import { z } from 'zod';
import { AskIdTextSchema, BoardInstantSchema, CardIdSchema } from '../refs.ts';
import { WorkReasonSchema } from '../work-events.ts';

/** THE ONE TABLE of how large a design may be. */
export const DESIGN_LIMITS = {
  pages: 100,
  pageBytes: 100 * 1024,
  pictures: 200,
  pictureBytes: 4 * 1024 * 1024,
  versionBytes: 25 * 1024 * 1024,
} as const;

/** The name a page has in a link (`&C12/rain`): its file name without the ending. */
const PAGE_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
/** `&C12/spec` is the task's spec, so no page of a design may be called that. */
export const SPEC_PAGE_ID = 'spec';
export const DesignPageIdSchema = z
  .string()
  .regex(PAGE_ID, 'a page is named with a-z, 0-9 and -, and starts and ends with a letter or a number')
  .refine(id => id !== SPEC_PAGE_ID, { message: 'spec is the name of the task’s spec: name the page something else' });

/** A part's name: the sha-256 of its bytes. */
export const DesignShaSchema = z.string().regex(/^[0-9a-f]{64}$/u, 'a part is named by the sha-256 of its bytes');

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(text => !/\p{Cc}/u.test(text), { message: 'one line, with no control characters' });

export const DesignPageSchema = z.strictObject({
  id: DesignPageIdSchema,
  title: oneLine(120),
  /** The heading it stands under in the list of pages. Pages of one group stand together. */
  group: oneLine(60).optional(),
  sha: DesignShaSchema,
  bytes: z.number().int().positive().max(DESIGN_LIMITS.pageBytes),
});
export type DesignPage = z.infer<typeof DesignPageSchema>;

export const DESIGN_PICTURE_TYPES = ['png', 'jpeg', 'webp', 'gif', 'svg'] as const;
export const DesignPictureTypeSchema = z.enum(DESIGN_PICTURE_TYPES);
export type DesignPictureType = z.infer<typeof DesignPictureTypeSchema>;

/** `pictures/bed.png`: the way to a picture inside the design's folder. Never out of it, never hidden. */
const PICTURE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._ -]{0,99}\/){0,4}[A-Za-z0-9_-][A-Za-z0-9._ -]{0,99}$/u;
export const DesignPicturePathSchema = z
  .string()
  .regex(PICTURE_PATH, 'a picture stands in the design’s own folder: letters, numbers, space, . _ and - only');

export const DesignPictureSchema = z.strictObject({
  path: DesignPicturePathSchema,
  sha: DesignShaSchema,
  bytes: z.number().int().positive().max(DESIGN_LIMITS.pictureBytes),
  type: DesignPictureTypeSchema,
});
export type DesignPicture = z.infer<typeof DesignPictureSchema>;

const unique = (names: readonly string[]): boolean => new Set(names).size === names.length;

/** Every group stands in one piece: a group that comes a second time would show two headings of one name. */
const groupsStandTogether = (pages: readonly DesignPage[]): boolean => {
  const seen = new Set<string>();
  // `null` before the first page: a page without a group is a heading's place of its own too.
  let last: string | undefined | null = null;
  for (const { group } of pages) {
    if (group === last) continue;
    if (seen.has(group ?? '')) return false;
    seen.add(group ?? '');
    last = group;
  }
  return true;
};

/** One version whole: its pages in the order they are read, and the pictures they show. */
export const DesignContentSchema = z
  .strictObject({
    pages: z.array(DesignPageSchema).min(1).max(DESIGN_LIMITS.pages),
    pictures: z.array(DesignPictureSchema).max(DESIGN_LIMITS.pictures),
  })
  .refine(content => unique(content.pages.map(page => page.id)), { message: 'two pages have one name' })
  .refine(content => unique(content.pictures.map(picture => picture.path)), { message: 'two pictures have one name' })
  .refine(content => groupsStandTogether(content.pages), { message: 'the pages of one group stand together' })
  .refine(content => designBytes(content) <= DESIGN_LIMITS.versionBytes, {
    message: `a design is at most ${String(DESIGN_LIMITS.versionBytes / 1024 / 1024)} MB in all`,
  });
export type DesignContent = z.infer<typeof DesignContentSchema>;

/** What a version takes in all; a part named twice is stored once and counted once. */
export function designBytes(content: {
  readonly pages: readonly Pick<DesignPage, 'sha' | 'bytes'>[];
  readonly pictures: readonly Pick<DesignPicture, 'sha' | 'bytes'>[];
}): number {
  const parts = new Map([...content.pages, ...content.pictures].map(part => [part.sha, part.bytes]));
  return [...parts.values()].reduce((sum, bytes) => sum + bytes, 0);
}

/**
 * `draft`: shown, nobody is asked. `waits`: the owner is asked. `approved`: it counts now. `changes`: the owner said "Change it".
 * `older`: a later version took its place. `withdrawn`: its ferret took it back.
 */
export const DESIGN_STATES = ['draft', 'waits', 'approved', 'changes', 'older', 'withdrawn'] as const;
export const DesignStateSchema = z.enum(DESIGN_STATES);
export type DesignState = z.infer<typeof DesignStateSchema>;

/** Who has to say yes: the owner, or nobody (a topic the owner lets run on its own). */
export const DESIGN_APPROVERS = ['owner', 'none'] as const;
export const DesignApproverSchema = z.enum(DESIGN_APPROVERS);
export type DesignApprover = z.infer<typeof DesignApproverSchema>;

const ReasonsSchema = z.array(z.strictObject({ code: z.string().min(1), text: z.string().min(1) })).max(8);
/** The owner's own words beside "Change it". */
export const DesignWordsSchema = z.string().max(20_000);
const VersionSchema = z.number().int().positive();

/** What the owner read last of one page: which text it was, and when. */
export const DesignReadSchema = z.strictObject({
  page: DesignPageIdSchema,
  sha: DesignShaSchema,
  at: BoardInstantSchema,
});
export type DesignRead = z.infer<typeof DesignReadSchema>;

/** `GET /v1/board/tasks/:taskId/design`: ONE version (the one asked for, else the one that waits, else the one in force, else the newest). */
export const DesignViewSchema = z.strictObject({
  task: CardIdSchema,
  version: VersionSchema,
  state: DesignStateSchema,
  at: BoardInstantSchema,
  pages: z.array(DesignPageSchema),
  pictures: z.array(DesignPictureSchema),
  newest: VersionSchema,
  /** The approved version that counts now. */
  inForce: VersionSchema.nullable(),
  /** Who has to say yes to the version shown; `null` for a draft. */
  approver: DesignApproverSchema.nullable(),
  /** Whether THIS caller's yes to THIS version would be taken. */
  canApprove: z.boolean(),
  /** Why it is asked. */
  reasons: ReasonsSchema,
  /** What the owner read last of each page of this version: no entry is new, another sha is changed since. Empty for a ferret. */
  reads: z.array(DesignReadSchema),
  /** The open item on the owner's agenda for this version. */
  agenda: AskIdTextSchema.optional(),
  /** `changes`: what the owner wrote. `withdrawn`: why. */
  words: DesignWordsSchema.optional(),
  /** The task's spec was written on an older design: the version it stands on, and the pages it names that are not the same any more. */
  specOnOlder: z.strictObject({ version: VersionSchema, pages: z.array(DesignPageIdSchema).min(1) }).optional(),
});
export type DesignView = z.infer<typeof DesignViewSchema>;

export const DesignStateAnswerSchema = z.strictObject({ design: DesignViewSchema.nullable() });
export type DesignStateAnswer = z.infer<typeof DesignStateAnswerSchema>;

/** What a write answers: the version it was about, and what its ferret does next. */
export const DesignWriteAnswerSchema = z.strictObject({ design: DesignViewSchema, next: z.string().optional() });
export type DesignWriteAnswer = z.infer<typeof DesignWriteAnswerSchema>;

/** `PUT …/design`: the parts are sent before, so a version names only what the daemon holds. */
export const DesignWriteRequestSchema = z.strictObject({
  content: DesignContentSchema,
  draft: z.literal(true).optional(),
});
export type DesignWriteRequest = z.infer<typeof DesignWriteRequestSchema>;

/** `POST …/design/approve`: a yes always names the version the person read. */
export const DesignApproveRequestSchema = z.strictObject({ version: VersionSchema });
export type DesignApproveRequest = z.infer<typeof DesignApproveRequestSchema>;

/** `POST …/design/withdraw`: its ferret takes back the version that waits, and says why. */
export const DesignWithdrawRequestSchema = z.strictObject({ reason: WorkReasonSchema });
export type DesignWithdrawRequest = z.infer<typeof DesignWithdrawRequestSchema>;

/** `POST …/design/missing`: which of these parts have still to be sent. */
export const DesignMissingRequestSchema = z.strictObject({
  shas: z
    .array(DesignShaSchema)
    .min(1)
    .max(DESIGN_LIMITS.pages + DESIGN_LIMITS.pictures),
});
export type DesignMissingRequest = z.infer<typeof DesignMissingRequestSchema>;
export const DesignMissingAnswerSchema = z.strictObject({ missing: z.array(DesignShaSchema) });
export type DesignMissingAnswer = z.infer<typeof DesignMissingAnswerSchema>;

/** `POST …/design/read`: the owner read this page to its end, as it was then. */
export const DesignReadRequestSchema = z.strictObject({ page: DesignPageIdSchema, sha: DesignShaSchema });
export type DesignReadRequest = z.infer<typeof DesignReadRequestSchema>;
export const DesignReadAnswerSchema = z.strictObject({ ok: z.literal(true) });
export type DesignReadAnswer = z.infer<typeof DesignReadAnswerSchema>;

/** base64 is four characters for three bytes. */
const MAX_BASE64 = Math.ceil(DESIGN_LIMITS.pictureBytes / 3) * 4;

/** `PUT …/design/parts/:sha`. The daemon reads what a picture is from its bytes: the sender does not say it. */
export const DesignPartRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), text: z.string().min(1).max(DESIGN_LIMITS.pageBytes) }),
  z.strictObject({ kind: z.literal('picture'), base64: z.base64().min(1).max(MAX_BASE64) }),
]);
export type DesignPartRequest = z.infer<typeof DesignPartRequestSchema>;

/** `GET …/design/parts/:sha`: always JSON, so a stored picture is never a page of the daemon's own address. */
export const DesignPartSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), text: z.string() }),
  z.strictObject({ kind: z.literal('picture'), type: DesignPictureTypeSchema, base64: z.string() }),
]);
export type DesignPart = z.infer<typeof DesignPartSchema>;

export const DesignPartAnswerSchema = z.strictObject({ sha: DesignShaSchema, bytes: z.number().int().positive() });
export type DesignPartAnswer = z.infer<typeof DesignPartAnswerSchema>;

/** The way to a task's design, for every caller of these routes. */
export const designPath = (
  task: string,
  rest:
    | ''
    | '/approve'
    | '/withdraw'
    | '/missing'
    | '/read'
    | '/comments'
    | `/comments/${string}`
    | `/parts/${string}` = '',
): string => `/v1/board/tasks/${encodeURIComponent(task)}/design${rest}`;

/** The largest body the part route takes: a picture in base64 with the few words around it. */
export const DESIGN_PART_BODY_BYTES = MAX_BASE64 + 1024;
