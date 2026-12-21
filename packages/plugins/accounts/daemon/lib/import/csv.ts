/**
 * A CSV file as rows of cells (RFC 4180): quoted cells may hold commas, doubled quotes and line breaks, a leading byte-order
 * mark is dropped, and `\r\n`, `\n` and `\r` all end a row. Malformed quoting is refused without quoting a cell.
 */
export function parseCsv(text: string): readonly (readonly string[])[] {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  let at = 0;
  const endRow = (): void => {
    row.push(cell);
    cell = '';
    closed = false;
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  while (at < source.length) {
    const character = source.charAt(at);
    if (quoted) {
      if (character !== '"') cell += character;
      else if (source.charAt(at + 1) === '"') {
        cell += '"';
        at += 1;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (character === '"' && cell === '' && !closed) quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
      closed = false;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source.charAt(at + 1) === '\n') at += 1;
      endRow();
    } else {
      if (closed || character === '"') throw new Error('The CSV has invalid quoting. Export it again and try again.');
      cell += character;
    }
    at += 1;
  }
  if (quoted) throw new Error('The CSV has an unclosed quoted cell. Export it again and try again.');
  if (cell !== '' || row.length > 0 || closed) endRow();
  return rows;
}
