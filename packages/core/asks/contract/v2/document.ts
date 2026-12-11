import { z } from 'zod';
import {
  AskKindSchema,
  AskOptionSchema,
  AskUrgencySchema,
  MAX_CONTEXT,
  MAX_OPTIONS,
  MAX_TITLE,
  MAX_WHY,
  RaiseInputSchema,
  RaiseTabSchema,
} from './input.ts';
import { AgendaFormFieldSchema, MAX_AGENDA_TABS } from '../snapshot/agenda.ts';

/** One tab of an item may hold at most this many BYTES (PLAN §2.1 `ask_tabs`: 64 KiB each). */
export const MAX_DOCUMENT_TAB_BYTES = 64 * 1_024;

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * AN AGENDA ITEM AS ONE EDITABLE DOCUMENT (`fy agenda show <id> --yaml` / `fy agenda patch <id> --file`).
 *
 * It is exactly what the store holds of what a person writes: the words, the options or fields, the urgency and the tabs in
 * order. Nothing derived (no state, no history, no who raised it), so a patch cannot say what it must not. `etag` is the
 * read-before-write token: the item as last read. `kind` is carried so the file says what it is, and may not change.
 * STRICT: an unknown key is refused by name, so a typo never silently does nothing.
 */
export const AskDocumentSchema = z
  .strictObject({
    etag: z.string().regex(/^A[1-9][0-9]{0,14}\.v[1-9][0-9]{0,9}$/u, 'the etag is the one `show --yaml` printed'),
    kind: AskKindSchema,
    title: z
      .string()
      .trim()
      .min(1)
      .max(MAX_TITLE)
      .regex(/^[^\r\n]*$/u, 'one line'),
    why: z.string().trim().min(1).max(MAX_WHY),
    recommendation: z.string().trim().min(1).max(MAX_WHY).optional(),
    howToResolve: z.string().trim().min(1).max(MAX_WHY).optional(),
    context: z.string().max(MAX_CONTEXT).optional(),
    options: z.array(AskOptionSchema).min(2).max(MAX_OPTIONS).optional(),
    fields: z.array(AgendaFormFieldSchema).min(1).optional(),
    urgency: AskUrgencySchema,
    tabs: z.array(RaiseTabSchema).max(MAX_AGENDA_TABS),
  })
  .superRefine((doc, context) => {
    doc.tabs.forEach((tab, index) => {
      if (bytes(tab.body) > MAX_DOCUMENT_TAB_BYTES)
        context.addIssue({
          code: 'custom',
          path: ['tabs', index, 'body'],
          message: `the tab "${tab.name}" is over ${MAX_DOCUMENT_TAB_BYTES / 1_024} KiB`,
        });
    });
  });
export type AskDocument = z.infer<typeof AskDocumentSchema>;

/** The tokens a document is checked against: the id and the store's version of the item (it moves on every change to it). */
export const etagOf = (id: string, version: number): string => `${id}.v${version}`;

/** What a document read returns: the document and its etag again (the header-sized token). */
export interface AskDocumentRead {
  readonly document: AskDocument;
  readonly etag: string;
}

/** The raise-shaped words a document carries, validated by the one schema every ask is: so a patch can never hold what a raise cannot. */
export const documentWords = (
  document: AskDocument,
  fixed: Pick<z.input<typeof RaiseInputSchema>, 'about' | 'from' | 'raisedBy'>,
): z.output<typeof RaiseInputSchema> => {
  const { etag: _etag, ...words } = document;
  return RaiseInputSchema.parse({
    ...words,
    tabs: words.tabs.length === 0 ? undefined : words.tabs,
    ...fixed,
  });
};
