/**
 * A CSV file as rows of cells (RFC 4180): quoted cells may hold commas, doubled quotes and line breaks, a leading byte-order
 * mark is dropped, and `\r\n`, `\n` and `\r` all end a row. Pure and total: text that is not tidy CSV still yields rows (an
 * unclosed quote runs to the end), and the format reader decides whether those rows are a known export.
 */
export function parseCsv(text: string): readonly (readonly string[])[] {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let at = 0;
  const endRow = (): void => {
    row.push(cell);
    cell = '';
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
      } else quoted = false;
    } else if (character === '"' && cell === '') quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source.charAt(at + 1) === '\n') at += 1;
      endRow();
    } else cell += character;
    at += 1;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}
