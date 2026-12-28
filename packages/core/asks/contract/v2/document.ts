import { z } from 'zod';
import { UNSTORABLE_TEXT_MESSAGE, storableText } from './text.ts';
import {
  AskKindSchema,
  AskOptionSchema,
  WrittenFormFieldSchema,
  MAX_CONTEXT,
  MAX_OPTION,
  MAX_OPTION_DETAIL,
  MAX_OPTION_GROUP,
  MAX_OPTION_PICK,
  MAX_OPTIONS,
  MAX_TITLE,
  MAX_WHY,
  RaiseInputSchema,
  RaiseTabSchema,
} from './input.ts';
import {
  AgendaFormFieldSchema,
  MAX_AGENDA_ASK_OPTION_DETAIL_LENGTH,
  MAX_AGENDA_ASK_OPTION_LENGTH,
  MAX_AGENDA_ASK_OPTIONS,
  MAX_AGENDA_FIELD_ID_LENGTH,
  MAX_AGENDA_FIELD_NAME_LENGTH,
  MAX_AGENDA_FIELDS,
  MAX_AGENDA_QUESTION_LENGTH,
  MAX_AGENDA_TAB_NAME_LENGTH,
  MAX_AGENDA_TABS,
  MAX_AGENDA_TABS_LENGTH,
} from '../snapshot/agenda.ts';

/**
 * The most a document FILE may hold, in UTF-8 bytes: the sum of what a raise lets each part be (a text is at most
 * four bytes a character; the tabs hold `MAX_AGENDA_TABS_LENGTH` characters together), doubled for the YAML around it
 * (keys, indentation, quoting). Derived, never a number of its own: a limit a raise changes moves this one. The CLI refuses a file above it before parsing.
 */
const UTF8_BYTES_PER_CHAR = 4;
const YAML_ROOM = 2;
const wordChars = MAX_TITLE + 3 * MAX_WHY + MAX_CONTEXT;
const optionChars =
  MAX_OPTIONS * (MAX_OPTION + MAX_OPTION_DETAIL + MAX_OPTION_GROUP + MAX_OPTION_PICK[0] + MAX_OPTION_PICK[1]);
const tabChars = MAX_AGENDA_TABS_LENGTH + MAX_AGENDA_TABS * MAX_AGENDA_TAB_NAME_LENGTH;
const fieldChars =
  MAX_AGENDA_FIELDS *
  (MAX_AGENDA_FIELD_ID_LENGTH +
    MAX_AGENDA_QUESTION_LENGTH +
    MAX_AGENDA_FIELD_NAME_LENGTH +
    MAX_AGENDA_ASK_OPTIONS * (MAX_AGENDA_ASK_OPTION_LENGTH + MAX_AGENDA_ASK_OPTION_DETAIL_LENGTH) +
    MAX_AGENDA_ASK_OPTIONS * MAX_AGENDA_ASK_OPTION_LENGTH);
export const MAX_DOCUMENT_FILE_BYTES =
  YAML_ROOM * UTF8_BYTES_PER_CHAR * (wordChars + optionChars + fieldChars + tabChars);

/**
 * AN AGENDA ITEM AS ONE EDITABLE DOCUMENT (`fy agenda show <id> --yaml` / `fy agenda put <id> --file`).
 *
 * It is exactly what the store holds of what a person writes: the words, the options or fields and the tabs in
 * order (the urgency is the item's own and a patch keeps it). Nothing derived (no state, no history, no who raised it), so a patch cannot say what it must not. `etag` is the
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
      .regex(/^[^\r\n]*$/u, 'one line')
      .refine(storableText, UNSTORABLE_TEXT_MESSAGE),
    why: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
    recommendation: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    howToResolve: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    options: z.array(AskOptionSchema).min(2).max(MAX_OPTIONS).optional(),
    fields: z.array(WrittenFormFieldSchema).min(1).max(MAX_AGENDA_FIELDS).optional(),
    tabs: z.array(RaiseTabSchema).max(MAX_AGENDA_TABS),
    /** The ferret's answer to the owner's question, written WITH the rewrite (one step); never stored in the item's words. */
    answer: z.string().trim().min(1).max(2_048).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    /** The fields left word for word as they were that still hold (a named list; never "all"). Checked, not stored. */
    stillTrue: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  })
  .superRefine((doc, context) => {
    // The one rule a raise has (`RaiseInputSchema`): each tab is at most `MAX_AGENDA_TABS_LENGTH` characters (`RaiseTabSchema`)
    // and all of them together are too, so an item `add` made can always be read, edited and patched back.
    if (doc.tabs.reduce((sum, tab) => sum + tab.body.length, 0) > MAX_AGENDA_TABS_LENGTH)
      context.addIssue({
        code: 'custom',
        path: ['tabs'],
        message: `the tabs together hold at most ${MAX_AGENDA_TABS_LENGTH} characters`,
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

/** The raise-shaped words a document carries (with the item's own urgency, which a document never says), validated by the one schema every ask is: so a patch can never hold what a raise cannot. */
export const documentWords = (
  document: AskDocument,
  fixed: Pick<z.input<typeof RaiseInputSchema>, 'about' | 'from' | 'raisedBy' | 'urgency'>,
): z.output<typeof RaiseInputSchema> => {
  const { etag: _etag, answer: _answer, stillTrue: _stillTrue, ...words } = document;
  return RaiseInputSchema.parse({
    ...words,
    tabs: words.tabs.length === 0 ? undefined : words.tabs,
    ...fixed,
  });
};

/**
 * What a document READ is parsed with: the same shape and limits of keys as {@link AskDocumentSchema} but none of its text rules. Those
 * rules guard what is STORED (a write is refused the NUL and the lone surrogate); a read hands back what the daemon holds byte for byte,
 * and an item stored before the rule may hold either, so refusing it here would make that item unreadable by the CLI.
 */
export const AskDocumentReadSchema = z.strictObject({
  etag: AskDocumentSchema.shape.etag,
  kind: AskKindSchema,
  title: z.string(),
  why: z.string(),
  recommendation: z.string().optional(),
  howToResolve: z.string().optional(),
  context: z.string().optional(),
  options: z.array(z.strictObject({ label: z.string(), description: z.string().optional() })).optional(),
  fields: z.array(AgendaFormFieldSchema).optional(),
  tabs: z.array(z.strictObject({ name: z.string(), body: z.string() })),
});
