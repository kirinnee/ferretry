/** @ferretry/plugin-writing/contract/testing: a prompt document to build tests on. */
import { DEFAULT_WRITING_PROMPT, type WritingDocument } from '../index.ts';

export function fakeWritingDocument(over: Partial<WritingDocument> = {}): WritingDocument {
  return { text: DEFAULT_WRITING_PROMPT, isDefault: true, etag: 'e1', problems: [], held: [], ...over };
}
