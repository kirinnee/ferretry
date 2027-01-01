/** Attachments (today's `service.ts` attachment schemas). */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

const NonNegativeInteger = z.number().int().nonnegative();
const PositiveInteger = z.number().int().positive();

// ── attachments ──────────────────────────────────────────────────────────────────────────────────

const AttachmentExtractionSchema = z
  .strictObject({
    method: z.enum(['pdfjs', 'docx-xml']),
    characters: NonNegativeInteger,
    truncated: z.boolean(),
    totalPages: PositiveInteger.optional(),
    pagesRead: NonNegativeInteger.optional(),
  })
  .superRefine((value, context) => {
    if ((value.totalPages === undefined) !== (value.pagesRead === undefined))
      context.addIssue({ code: 'custom', message: 'totalPages and pagesRead must appear together' });
    if (value.pagesRead !== undefined && value.totalPages !== undefined && value.pagesRead > value.totalPages)
      context.addIssue({ code: 'custom', message: 'pagesRead may not exceed totalPages', path: ['pagesRead'] });
  });

const AttachmentExtractionFailureSchema = z.strictObject({
  code: z.enum([
    'password_protected_document',
    'no_extractable_text',
    'unreadable_document',
    'document_extraction_timeout',
    'document_too_complex',
  ]),
  message: z.string().min(1),
});

const AttachmentEncryptionSchema = z.discriminatedUnion('locked', [
  z.strictObject({ kind: z.literal('pdf'), locked: z.literal(true) }),
  z.strictObject({
    kind: z.literal('pdf'),
    locked: z.literal(false),
    expiresAt: InstantSchema,
    decryptedSize: PositiveInteger,
  }),
]);

export const AttachmentViewSchema = z
  .strictObject({
    id: z.string().min(1),
    filename: z.string().min(1),
    mime: z.string().min(1),
    size: NonNegativeInteger,
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
    createdAt: InstantSchema,
    textExtraction: AttachmentExtractionSchema.optional(),
    textExtractionFailure: AttachmentExtractionFailureSchema.optional(),
    encrypted: AttachmentEncryptionSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.textExtraction !== undefined && value.textExtractionFailure !== undefined)
      context.addIssue({ code: 'custom', message: 'extraction success and failure are mutually exclusive' });
    if (value.encrypted?.locked === true && value.textExtraction !== undefined)
      context.addIssue({ code: 'custom', message: 'a locked attachment cannot expose extracted text' });
  });
export type AttachmentView = z.infer<typeof AttachmentViewSchema>;

export const AttachmentUploadRequestSchema = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  mime: z.string().trim().min(1).max(255),
  base64: z.string().min(1),
});
export type AttachmentUploadRequest = z.infer<typeof AttachmentUploadRequestSchema>;

export const AttachmentUnlockRequestSchema = z.strictObject({ password: z.string().min(1).max(4_096) });
export type AttachmentUnlockRequest = z.infer<typeof AttachmentUnlockRequestSchema>;

export const AttachmentDownloadSchema = z.strictObject({ attachment: AttachmentViewSchema, base64: z.string().min(1) });
export type AttachmentDownload = z.infer<typeof AttachmentDownloadSchema>;
