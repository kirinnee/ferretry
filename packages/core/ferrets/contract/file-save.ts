/**
 * SAFE SAVE: THE ROW, ITS WORDS AND ITS LIMITS (docs/grants.md, docs/audit.md, docs/security.md).
 *
 * `PUT /v1/ferrets/:ferretId/fs/file?path=` lets a PERSON replace the text of one existing file of a ferret's folder, and
 * never silently overwrite what a ferret wrote in the meantime: the read (`GET .../fs/file`) answers a `version` (the
 * SHA-256 of the exact bytes on disk) and a save sends it back; a file that no longer has that version is refused
 * `409 changed` with what is there now. The daemon's route and the app's client read this one module, so the numbers and
 * the words are one fact.
 *
 * The same read also answers "has it changed?": `GET .../fs/file?path=&known=<version>` runs in full as ever (the fence, the
 * grants, the secret check) and only at the end, when the file is not masked and still has `known`, answers
 * {@link FsUnchangedSchema} instead of the text. A masked file answers as it always does and never a version.
 */
import { endpoint, endpoints, policyRef } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The most one saved file holds, in bytes: the read's one mebibyte (`MAX_FILE_BYTES`), because a file the editor cannot open it must not write. */
export const SAVE_MAX_BYTES = 1024 * 1024;

/**
 * The most body bytes the route reads, refused (`413 body_too_large`) before any work. JSON can spell one byte as six
 * (`\u0001`), so a file at {@link SAVE_MAX_BYTES} always fits; the CONTENT is held to {@link SAVE_MAX_BYTES} separately.
 */
export const SAVE_MAX_BODY_BYTES = SAVE_MAX_BYTES * 6 + 1024;

/** The audit kind of one save: the ferret id and the actor, never a path, a hash or a byte of content. */
export const FILE_SAVED_AUDIT = policyRef('audit', 'file.saved');

/** A SHA-256 as 64 lowercase hex characters: the shape of a version, wherever one is sent (a save, a `known=` read). */
export const FS_VERSION_PATTERN = /^[0-9a-f]{64}$/;
const VersionSchema = z.string().regex(FS_VERSION_PATTERN, 'a version is 64 lowercase hex characters');

/** What `fs/file?known=` answers when the file still has the version the caller holds: the version, and no text. */
export const FsUnchangedSchema = z.strictObject({ unchanged: z.literal(true), version: VersionSchema });
export type FsUnchanged = z.infer<typeof FsUnchangedSchema>;

/** Why a text file is shown but not editable: the word an app can show. */
export const FS_READ_ONLY_REASONS = ['masked', 'not-text', 'too-large', 'linked', 'ignored'] as const;
export const FsReadOnlyReasonSchema = z.enum(FS_READ_ONLY_REASONS);
export type FsReadOnlyReason = z.infer<typeof FsReadOnlyReasonSchema>;

/** What a save sends: the whole new text and the version it was made from. Nothing else is read. */
export const FsSaveRequestSchema = z.strictObject({
  content: z.string(),
  version: VersionSchema,
});
export type FsSaveRequest = z.infer<typeof FsSaveRequestSchema>;

/** What a save answers: the SHA-256 of the bytes this save put on disk (or found already there). */
export const FsSaveAnswerSchema = z.strictObject({ version: VersionSchema });
export type FsSaveAnswer = z.infer<typeof FsSaveAnswerSchema>;

/**
 * The extra body of `409 changed`: the file as it is now, when this caller may see it. Absent when the change was
 * noticed too late to hand a faithful copy over (the file moved while the save was being made); read the file again.
 */
export const FsSaveChangedSchema = z.object({
  current: z.strictObject({ content: z.string(), version: VersionSchema }).optional(),
});
export type FsSaveChanged = z.infer<typeof FsSaveChangedSchema>;

/** The refusal codes of a save the daemon says itself (the walk's own are `denied`, `ignored`, `not_found`, `not_a_file`, `invalid_path`). */
export const SAVE_REFUSALS = ['changed', 'holds_secret', 'too_large', 'not_text', 'invalid_content'] as const;
export type SaveRefusalCode = (typeof SAVE_REFUSALS)[number];

/** Every file-editing row of Ferrets, once. What a caller must hold lives in the manifest (`manifest/actions/70-fs.actions.ts`). */
export const FerretFileEndpoints = endpoints({
  save: endpoint('PUT /v1/ferrets/:ferretId/fs/file', {
    request: FsSaveRequestSchema,
    maxBytes: SAVE_MAX_BODY_BYTES,
    response: FsSaveAnswerSchema,
  }),
});
