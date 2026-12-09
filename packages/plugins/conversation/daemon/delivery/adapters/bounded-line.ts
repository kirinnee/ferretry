/** The kernel state port's record cap (`MAX_JSONL_RECORD_BYTES`, 1 MiB): a line over it is refused at append. */
const RECORD_CAP_BYTES = 1024 * 1024;
/** The most an encoded ledger or inbox line may hold before its long texts are shortened: the cap, with room to spare. */
const LINE_BUDGET_BYTES = RECORD_CAP_BYTES - 64 * 1024;
/** What stays of a shortened text: its first characters. */
const PREVIEW_CHARS = 200;
/** A text this short is never worth shortening: it cannot be what made the line big. */
const SHORTEST_CUT = 4_096;

/** The words that stand for a big text: its first characters (never a cut surrogate pair) and how long it was. */
function previewOf(text: string): string {
  const cut = text.slice(0, PREVIEW_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  const head = last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
  return `${head}… [${text.length} characters; the whole text is not kept in this line]`;
}

/**
 * A line as the state port will take it: unchanged when it fits, and otherwise with each named text field
 * shortened to a preview, in order, until it does.
 *
 * A message too big for a record is typed by pointer (the turn document or the queued payload file holds the whole
 * text, and the row's `matchText` is that pointer), so the row and the inbox line only ever need to SAY what was sent.
 * A line that still does not fit after every named field was shortened is returned as it is, and the port refuses it.
 */
export function boundedLine<T extends object>(line: T, fields: readonly (keyof T & string)[]): T {
  if (Buffer.byteLength(JSON.stringify(line), 'utf8') <= LINE_BUDGET_BYTES) return line;
  const shortened = { ...line } as Record<string, unknown>;
  for (const field of fields) {
    const value = shortened[field];
    if (typeof value !== 'string' || value.length <= SHORTEST_CUT) continue;
    shortened[field] = previewOf(value);
    if (Buffer.byteLength(JSON.stringify(shortened), 'utf8') <= LINE_BUDGET_BYTES) break;
  }
  return shortened as T;
}
