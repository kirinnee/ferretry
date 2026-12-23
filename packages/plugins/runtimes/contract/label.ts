/**
 * The name a person gives a runtime (`label` in its file): shown as typed, any letters and spaces. The file name stays
 * the runtime's id, so nothing that refers to a runtime moves when the label changes.
 */
import { z } from 'zod';

export const RUNTIME_LABEL_MAX = 60;

/** Whether a text holds a control character or a line break (C0, DEL, C1, and the Unicode line and paragraph separators). */
const holdsControl = (text: string): boolean =>
  [...text].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
  });

/** Trimmed, 1 to 60 characters, no control characters or line breaks. */
export const RuntimeLabelSchema = z
  .string()
  .trim()
  .min(1, 'a name needs at least one character')
  .max(RUNTIME_LABEL_MAX, `a name is at most ${RUNTIME_LABEL_MAX} characters`)
  .refine(text => !holdsControl(text), 'a name holds a control character or a line break');
export type RuntimeLabel = z.infer<typeof RuntimeLabelSchema>;

/** The sentence a label that another runtime already shows is refused with. */
export const labelTakenSentence = (label: string): string => `${label} is already the name of another runtime.`;

/** Whether `label` is one of `others` (the labels of every OTHER runtime), ignoring case: two runtimes never show the same name. */
export const labelTaken = (others: Iterable<string | undefined>, label: string): boolean => {
  const wanted = label.toLowerCase();
  for (const other of others) if (other?.toLowerCase() === wanted) return true;
  return false;
};

/**
 * What a reader of `GET /v1/runtimes` sends to be told the names. A page opened before an update reads that answer strictly and would
 * refuse all of it for a field it does not know, so `label` is only sent to one that asks.
 */
export const WITH_NAMES = { names: '1' } as const;
